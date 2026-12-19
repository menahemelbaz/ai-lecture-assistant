import { type BufferedAudioPacket } from "./wavEncoder.js";
import { StreamUploader } from "./streamUploader.js";
import { measureSilence, type SilenceMeasurement } from "./silenceDetector.js";
import { sendToBackground } from "./backgroundMessages.js";
import { BoardWatcher } from "./boardWatcher.js";
import { BoardUploader } from "./boardUploader.js";

const TARGET_SAMPLE_RATE = 16000;

/** Samples per audio callback (the ScriptProcessor buffer size). */
const BLOCK_SAMPLES = 4096;

/** The server rejects audio over 30 s or a body over 1 MiB. */
const MAX_PACKET_SECONDS = 30;
const MAX_PACKET_BYTES = 1024 * 1024;
const WAV_HEADER_BYTES = 44;
const BYTES_PER_SAMPLE = 2;

/** Less buffered audio than this is not worth sending before an AI request. */
const MIN_FLUSH_SECONDS = 3;
const FLUSH_WAIT_MS = 5000;

/**
 * Silent capture (while the video plays) after which the user is told that no
 * sound arrives. About 60 s: two full packets, each just under 30 s.
 */
const SILENCE_NOTICE_SECONDS = 55;

/**
 * Board capture video: the tab at its real pixel size (Chrome otherwise may
 * deliver a small default), at a low frame rate since only still pictures are
 * read.
 */
const BOARD_VIDEO_MAX_WIDTH = 3840;
const BOARD_VIDEO_MAX_HEIGHT = 2160;
const BOARD_VIDEO_MAX_FRAME_RATE = 2;

/** Extends the standard media constraints with Chrome's tab-capture properties. */
type ChromeTabAudioConstraints = MediaTrackConstraints & {
  mandatory: {
    chromeMediaSource: "tab";
    chromeMediaSourceId: string;
  };
};

let capturedStream: MediaStream | null = null;
let audioContext: AudioContext | null = null;
let sourceNode: MediaStreamAudioSourceNode | null = null;
let processorNode: ScriptProcessorNode | null = null;
let playbackGainNode: GainNode | null = null;
let silentGainNode: GainNode | null = null;

let bufferedChunks: Float32Array[] = [];
let bufferedSamples = 0;

/** When each buffered block was received (parallel to bufferedChunks). */
let bufferedTimes: number[] = [];
let isCapturing = false;

/** The lecture session the buffered audio belongs to. */
let lectureSessionId: string | null = null;

/** Captured seconds since the last packet with sound (paused time not included). */
let silentStreakSeconds = 0;

/** The "no sound" notice was sent for the current silence streak. */
let silenceNoticeSent = false;

function resetBufferedAudio(): void {
  bufferedChunks = [];
  bufferedTimes = [];
  bufferedSamples = 0;
}

/** Detach the current buffer before upload so new samples can accumulate separately. */
function takeBufferedAudio(): BufferedAudioPacket | null {
  if (bufferedSamples === 0) {
    return null;
  }

  const packet: BufferedAudioPacket = {
    chunks: bufferedChunks,
    totalSamples: bufferedSamples,
  };

  resetBufferedAudio();

  return packet;
}

function getCurrentSampleRate(): number {
  return audioContext?.sampleRate ?? TARGET_SAMPLE_RATE;
}

/** The most samples one packet may hold at this sample rate. */
function getMaxPacketSamples(sampleRate: number): number {
  return Math.min(
    Math.floor(sampleRate * MAX_PACKET_SECONDS),
    Math.floor((MAX_PACKET_BYTES - WAV_HEADER_BYTES) / BYTES_PER_SAMPLE),
  );
}

/** Asks the background to show or remove the "no sound" notice. */
function notifySilence(silent: boolean): void {
  sendToBackground({
    type: "AUDIO_SILENCE",
    silent,
    lectureSessionId: lectureSessionId ?? undefined,
  }).catch((error: unknown) => {
    console.warn("Could not report silent audio:", error);
  });
}

/**
 * Counts silent capture time. The notice is sent once per streak; audio with
 * sound ends the streak and removes the notice.
 */
function trackSilence(measurement: SilenceMeasurement): void {
  if (!measurement.silent) {
    silentStreakSeconds = 0;

    if (silenceNoticeSent) {
      silenceNoticeSent = false;
      notifySilence(false);
    }

    return;
  }

  silentStreakSeconds += measurement.totalSeconds;

  if (!silenceNoticeSent && silentStreakSeconds >= SILENCE_NOTICE_SECONDS) {
    silenceNoticeSent = true;
    notifySilence(true);
  }
}

/**
 * Hands the buffered audio to the uploader without waiting for it. A silent
 * packet is dropped: it would only use up transcription minutes. Dropping it
 * changes no upload or error state.
 */
function queueBufferedAudio(): void {
  const packet = takeBufferedAudio();

  if (!packet || lectureSessionId === null) {
    return;
  }

  const sampleRate = getCurrentSampleRate();
  const measurement = measureSilence(packet, sampleRate);

  console.debug(
    `Audio packet ${measurement.totalSeconds.toFixed(1)} s: ` +
      `max window RMS ${measurement.maxWindowRms.toFixed(4)}, ` +
      `voiced ${measurement.voicedSeconds.toFixed(1)} s, ` +
      (measurement.silent ? "skipped (silent)" : "sent"),
  );

  trackSilence(measurement);

  if (!measurement.silent) {
    StreamUploader.queueUpload(packet, sampleRate, lectureSessionId);
  }
}

/** Disconnect each node independently because the graph may be partially initialized. */
function disconnectAudioGraph(): void {
  try {
    sourceNode?.disconnect();
  } catch {}

  try {
    processorNode?.disconnect();
  } catch {}

  try {
    playbackGainNode?.disconnect();
  } catch {}

  try {
    silentGainNode?.disconnect();
  } catch {}

  sourceNode = null;
  processorNode = null;
  playbackGainNode = null;
  silentGainNode = null;
}

/**
 * Audio, plus the tab's video for board capture. Both come from one call: a
 * second capture of an already captured tab is likely to fail. If the call
 * with video fails, audio is requested alone exactly as without board capture.
 */
async function getTabStream(streamId: string, withVideo: boolean): Promise<MediaStream> {
  const audio = {
    mandatory: {
      chromeMediaSource: "tab",
      chromeMediaSourceId: streamId,
    },
  } as unknown as ChromeTabAudioConstraints;

  if (withVideo) {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio,
        video: {
          mandatory: {
            chromeMediaSource: "tab",
            chromeMediaSourceId: streamId,
            maxWidth: BOARD_VIDEO_MAX_WIDTH,
            maxHeight: BOARD_VIDEO_MAX_HEIGHT,
            maxFrameRate: BOARD_VIDEO_MAX_FRAME_RATE,
          },
        } as unknown as MediaTrackConstraints,
      });
    } catch (error) {
      console.warn("Tab video capture failed; board capture is off for this capture:", error);
    }
  }

  return await navigator.mediaDevices.getUserMedia({ audio, video: false });
}

async function startTabCapture(
  streamId: string,
  boardCapture = false,
  boardDebugFrames = false,
): Promise<void> {
  await stopTabCapture();

  capturedStream = await getTabStream(streamId, boardCapture);

  const videoTrack = capturedStream.getVideoTracks()[0];

  if (videoTrack) {
    BoardWatcher.attach(videoTrack, boardDebugFrames);
  }

  // Route the captured audio back to the output so the tab remains audible.
  audioContext = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
  await audioContext.resume();

  sourceNode = audioContext.createMediaStreamSource(capturedStream);

  playbackGainNode = audioContext.createGain();
  playbackGainNode.gain.value = 1;

  sourceNode.connect(playbackGainNode);
  playbackGainNode.connect(audioContext.destination);

  // Keep the processor connected through a silent output node so audio events continue.
  processorNode = audioContext.createScriptProcessor(BLOCK_SAMPLES, 1, 1);
  silentGainNode = audioContext.createGain();
  silentGainNode.gain.value = 0;

  sourceNode.connect(processorNode);
  processorNode.connect(silentGainNode);
  silentGainNode.connect(audioContext.destination);

  // From the context's real rate, in case the browser did not honor 16 kHz.
  const maxPacketSamples = getMaxPacketSamples(audioContext.sampleRate);

  processorNode.onaudioprocess = (event: AudioProcessingEvent) => {
    if (!isCapturing) {
      return;
    }

    const input = event.inputBuffer.getChannelData(0);

    bufferedChunks.push(new Float32Array(input));
    bufferedTimes.push(Date.now());
    bufferedSamples += input.length;

    // Silence the processor's output because playback uses a separate gain path.
    const output = event.outputBuffer.getChannelData(0);
    output.fill(0);

    // Send now if one more block would exceed the limit. Waiting until the
    // limit is reached would overshoot it by part of a block.
    if (bufferedSamples + BLOCK_SAMPLES > maxPacketSamples) {
      queueBufferedAudio();
    }
  };

  // Remain paused until the content script reports that video playback has started.
  isCapturing = false;
}

/** Queues what was recorded so far; the upload continues in the background. */
function pauseTabCapture(): void {
  if (!isCapturing) {
    return;
  }

  isCapturing = false;
  queueBufferedAudio();
}

/**
 * Pauses because the tab now plays a different lecture. Audio received since
 * that video started is dropped. The rest belongs to the recorded lecture: it
 * stays buffered and is sent if that lecture continues, or discarded with its
 * transcript if the user starts a new session.
 */
function holdTabCapture(discardSince: number): void {
  isCapturing = false;
  BoardWatcher.hold();

  const firstDropped = bufferedTimes.findIndex((time) => time >= discardSince);

  if (firstDropped === -1) {
    return;
  }

  bufferedChunks = bufferedChunks.slice(0, firstDropped);
  bufferedTimes = bufferedTimes.slice(0, firstDropped);
  bufferedSamples = bufferedChunks.reduce((total, chunk) => total + chunk.length, 0);
}

/**
 * Starts or continues recording for a lecture session. A new session id means
 * the previous transcript was deleted, so its unsent audio is discarded too.
 */
async function resumeTabCapture(sessionId: string): Promise<void> {
  if (!capturedStream || !audioContext || !processorNode) {
    throw new Error("Tab capture is not active");
  }

  if (sessionId !== lectureSessionId) {
    resetBufferedAudio();
    silentStreakSeconds = 0;
    lectureSessionId = sessionId;
    StreamUploader.setActiveSession(sessionId);
    BoardWatcher.setSession(sessionId);
  }

  await audioContext.resume();
  isCapturing = true;
}

/**
 * Transcribes the audio buffered so far, so an AI request covers it. Silent
 * audio is dropped, so the wait is only for uploads already running.
 */
async function flushPendingAudio(): Promise<void> {
  if (bufferedSamples >= MIN_FLUSH_SECONDS * getCurrentSampleRate()) {
    queueBufferedAudio();
  }

  await StreamUploader.waitForPendingUploads(FLUSH_WAIT_MS);
}

/**
 * Stops board capture for the rest of this capture: the watcher stops, frames
 * not yet sent are dropped, a reading still running is discarded, and the
 * video track is stopped and removed from the stream. The audio track and its
 * processing are untouched. Only a new capture (startTabCapture) asks for the
 * tab's video again.
 */
function stopBoardCapture(): void {
  BoardWatcher.detach();
  BoardUploader.stop();

  if (!capturedStream) {
    return;
  }

  for (const track of capturedStream.getVideoTracks()) {
    track.stop();
    capturedStream.removeTrack(track);
  }
}

/**
 * Ends capture. The transcript is deleted on stop, so unsent audio is
 * discarded instead of using up the user's transcription minutes.
 */
async function stopTabCapture(): Promise<void> {
  isCapturing = false;
  lectureSessionId = null;
  silentStreakSeconds = 0;
  silenceNoticeSent = false;
  resetBufferedAudio();
  StreamUploader.setActiveSession(null);
  BoardWatcher.detach();
  BoardWatcher.setSession(null);

  if (processorNode) {
    processorNode.onaudioprocess = null;
  }

  disconnectAudioGraph();

  if (capturedStream) {
    capturedStream.getTracks().forEach((track) => track.stop());
    capturedStream = null;
  }

  if (audioContext) {
    await audioContext.close();
    audioContext = null;
  }
}

export const AudioCaptureController = {
  startTabCapture,
  pauseTabCapture,
  holdTabCapture,
  resumeTabCapture,
  stopTabCapture,
  stopBoardCapture,
  flushPendingAudio,
};
