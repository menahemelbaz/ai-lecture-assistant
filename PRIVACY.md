# Privacy Policy for AI Lecture Assistant

Last updated: December 25, 2026

AI Lecture Assistant is a Chrome extension that captures audio from a browser
tab you choose, transcribes the lecture, optionally reads the slides and board
shown in the lecture video, and uses the transcript to answer your questions,
write summaries and create practice questions. It works
through the AI Lecture Assistant server, which is run by the developer and
sends your requests to OpenAI.

## Signing in with Google

You sign in with your Google account. Google shows its own sign-in page and
gives the extension a signed sign-in token. The server checks that token
against Google's public keys and does not keep it. From it, the server stores
your **Google account ID** and your **email address**. The token may also
contain your name and profile picture; the server does not use or store them.

After you sign in, the server gives the extension a session token, which is
valid for 30 days.

## What the server stores

The server stores only what it needs to run your account and the daily free
quota:

- **Your account:** an internal user ID, your Google account ID, your email
  address, your plan and the date the account was created.
- **Sessions:** for each signed-in browser, a one-way hash of the session token
  (never the token itself) and its expiry date. Expired sessions are deleted
  the next time you sign in.
- **Daily usage:** for each day you use the extension, the number of
  transcribed audio seconds, the number of AI actions, the number of board
  pictures read, and an estimate of what the requests cost the developer.
- **Quiz sets:** for each practice quiz, an ID, the time it was created and how
  many of its questions were used. Old quiz sets are removed when you start a
  new quiz.
- **The total estimated cost of all free users for the month.** This total is
  not linked to any user.
- **After an account is deleted:** that day's audio seconds, AI action count
  and board picture count, linked only to a one-way hash of the Google account ID (no email, no
  user ID). This stops the daily quota from resetting when an account is
  deleted and created again. It is deleted after that day ends (Israel time).

The server does **not** store your audio, pictures of the lecture video, the
text read from them, transcripts, questions, answers, summaries or quiz
content. They are processed only to answer the request and
are not written to the database, to disk or to the logs.

## What is sent to OpenAI

OpenAI processes your lecture content to provide the features:

- Audio from the tab you chose, in chunks of up to 30 seconds, for
  transcription.
- Pictures of the lecture video, if "Read slides and board" is on (see
  "Reading slides and the board" below), to read the text on them.
- The transcript, your chat questions, and quiz topics and earlier quiz
  questions, to create answers, summaries and practice questions.
- Each new practice question and its answer options, together with the
  transcript, to check the question before you see it.
- Each new summary, together with the transcript, to check it before you see it.

The server sends these requests with the developer's own OpenAI account. It
does not send your email or Google account ID to OpenAI. It does send a hashed
identifier (not your email or user ID) that helps OpenAI reuse cached parts of
repeated requests. OpenAI processes this data under its own API terms and
policies; how long OpenAI keeps API data, and whether it uses it for
training, is described in OpenAI's
[API data usage policy](https://developers.openai.com/api/docs/guides/your-data).
OpenAI is based in the United States.

The page address, page title and video information are used only inside the
extension to tell lectures apart. They are not sent to the server.

## Reading slides and the board

While a lecture is being recorded and the "Read slides and board" setting is
on (it is on by default), the extension takes pictures of the lecture video:

- **Only the video area of the recorded tab.** It never takes pictures of
  other tabs, other windows or your desktop.
- **When:** roughly when the slide or board changes, at most about once a
  minute while the lecturer is writing, and when you pause the video. A
  picture is also taken right before you open the chat, summary or quiz, and
  is sent when you ask a question or request a summary or quiz, if the screen
  is not in the transcript yet.
- **What is in a picture:** before a picture is sent, it is cropped to the
  video, and the extension's own buttons and panels are covered. Anything the
  website shows on top of the video (for example its player controls or
  captions) may be included. People visible in the video, such as the
  lecturer or students, are in the picture.

The pictures are sent through the server to OpenAI to read the text on the
slide or board. The server does not store them: they are not written to the
database, to disk or to the logs. The text read from a picture is added to the
transcript on your computer as lines starting with "[Board mm:ss]" (the video
time), and is used like the rest of the transcript, including in your chat
questions, summaries and quizzes.

To stop it, turn off "Read slides and board" in the extension's settings.
Turning it off stops taking and sending pictures at once; audio recording
continues. Turning it on again applies the next time you start recording with
the extension's button. Withdrawing your privacy consent stops all recording.

## Hosting and logs

The server and its database are hosted by Render in Frankfurt, Germany (EU).
All traffic between the extension and the server uses HTTPS.

Server logs record technical details of each request: the method, the address
on the server, the status code, the response time and your IP address. Some
log lines also include your internal user ID (for example when you sign in) and
usage numbers such as audio seconds and token counts; for a board picture, its
size in bytes, the kind of content found and the length of the text read from
it. The logs never contain audio,
pictures, transcripts, questions, answers, emails or tokens. Render keeps logs
for a limited time and then deletes them.

## What the extension stores on your computer

The extension stores data in Chrome's extension storage on your computer:

- **The current lecture:** its transcript (including the text read from the
  slides and board), your chat history, and the lecture
  details (page address, page title, video address and length). They are
  deleted when you stop the recording, when you start recording a different
  lecture and confirm, or when you delete your account.
- **Recording state:** which tab is being recorded, so recording can continue
  after Chrome restarts the extension's background process. It is deleted when
  you stop the recording or delete your account.
- **Your session:** the session token, its expiry date and your email
  address. They are deleted when you sign out or delete your account, or when
  the server no longer accepts the session.
- **Your privacy consent:** whether you accepted the privacy terms. It is
  deleted if you withdraw consent in the settings.
- **The "Read slides and board" setting:** whether you turned it off or on.
  It is stored only after you change it.

Audio is kept only briefly in memory until it is uploaded for transcription.
Pictures of the lecture video are also kept only in memory: the last few, to
choose which one to send, are replaced by newer ones and are dropped when the
recording stops or "Read slides and board" is turned off. Neither audio nor
pictures are ever saved to disk.

## Other services the extension loads

- **Google Fonts** (fonts.googleapis.com): fonts for the settings page and for
  the panels the extension shows on lecture pages.
- **cdnjs** (cdnjs.cloudflare.com): the Font Awesome icon set for those panels.

These services receive normal web request information, such as your IP
address and browser details. They do not receive your audio, pictures, transcript,
chat content, email or tokens. The math formatting library (KaTeX) is included in
the extension and loads nothing from the internet.

## What the extension does not do

- It does not capture your microphone or your camera, only audio and pictures
  of the video from the tab you choose.
- It does not sell your data, use it for advertising, or share it with data
  brokers.
- It does not use analytics or tracking services.
- No person reads your lecture content. The developer has no access to it,
  because the server does not store it.

## Daily free quota

Every account gets a free daily amount of transcription minutes, AI actions
and board pictures. It resets at midnight Israel time. To enforce it, the server counts
your usage as described above.

## Deleting your account

You can delete your account with the "Delete account" button in the
extension's settings, or by emailing elbazmm7700@gmail.com from the address
you signed in with.

Deleting your account deletes your user record, all your sessions, your daily
usage history and your quiz sets. The only thing kept is the same-day usage
count described in "What the server stores", until that day ends. Server logs
and the hosting provider's database backups are deleted when their normal
retention period ends.

## Uninstalling

Uninstalling the extension deletes everything it stored on your computer. Your
server account stays until you delete it (see above). Sessions that are no
longer used expire after 30 days.

## Limited Use

AI Lecture Assistant's use of information received through Chrome APIs follows
the Chrome Web Store User Data Policy, including the Limited Use requirements.
Your information is used only to provide the extension's features described
here.

## Changes to this policy

If the extension's data practices change, this policy will be updated and the
date at the top will change.

## Contact

For questions about this policy or your data, email elbazmm7700@gmail.com.
