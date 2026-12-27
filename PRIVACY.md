[עברית](#מדיניות-הפרטיות-של-ai-lecture-assistant) | [English](#privacy-policy-for-ai-lecture-assistant)

<div dir="rtl">

# מדיניות הפרטיות של AI Lecture Assistant

עדכון אחרון: 27 בדצמבר 2026

התוסף AI Lecture Assistant ל-Chrome קולט קול מלשונית דפדפן שבחרת, מתמלל את
ההרצאה, קורא (אם האפשרות פעילה) את השקופיות והלוח שמוצגים בסרטון ההרצאה,
ומשתמש בתמלול כדי לענות על השאלות שלך, לכתוב סיכומים וליצור שאלות תרגול.
התוסף פועל דרך השרת של AI Lecture Assistant, שמופעל בידי מפתח התוסף ושולח את
הבקשות שלך אל OpenAI.

## התחברות עם Google

ההתחברות היא באמצעות חשבון Google שלך. Google מציגה דף התחברות משלה ומעבירה
לתוסף אסימון התחברות חתום. השרת בודק את האסימון מול המפתחות הציבוריים של Google
ולא שומר אותו. מתוך האסימון השרת שומר את **מזהה חשבון Google** שלך ואת **כתובת
האימייל** שלך. האסימון עשוי לכלול גם את השם ואת תמונת הפרופיל שלך; השרת לא
משתמש בהם ולא שומר אותם.

לאחר ההתחברות השרת מעביר לתוסף אסימון חיבור, שתקף ל-30 יום.

## מה השרת שומר

השרת שומר רק את מה שדרוש לניהול החשבון שלך ושל המכסה היומית החינמית:

- **החשבון שלך:** מזהה משתמש פנימי, מזהה חשבון Google שלך, כתובת האימייל שלך,
  סוג התוכנית שלך והתאריך שבו נוצר החשבון.
- **חיבורים:** לכל דפדפן מחובר, גיבוב (hash) חד-כיווני של אסימון החיבור (לעולם לא
  האסימון עצמו) ותאריך התפוגה שלו. חיבורים שפג תוקפם נמחקים בפעם הבאה שמתבצעת
  התחברות לחשבון שלך.
- **שימוש יומי:** לכל יום שבו נעשה שימוש בתוסף, מספר שניות הקול שתומללו, מספר
  פעולות ה-AI, מספר תמונות הלוח שנקראו, והערכה של עלות הבקשות למפתח התוסף.
- **ערכות תרגול:** לכל תרגול, מזהה, מועד היצירה ומספר השאלות שנוצלו מתוכו. ערכות
  תרגול ישנות נמחקות כשמתחיל תרגול חדש.
- **העלות המשוערת הכוללת של כל משתמשי התוכנית החינמית באותו חודש.** הסכום הזה לא מקושר
  לאף משתמש.
- **לאחר מחיקת חשבון:** שניות הקול, מספר פעולות ה-AI ומספר תמונות הלוח של אותו
  יום, שמקושרים רק לגיבוב חד-כיווני של מזהה חשבון Google (ללא אימייל וללא מזהה
  משתמש). כך המכסה היומית לא מתאפסת כשחשבון נמחק ונוצר מחדש. לאחר שאותו
  יום מסתיים (לפי שעון ישראל) כבר לא נעשה שימוש בנתונים האלה, והם נמחקים בפעם הבאה שמשתמש כלשהו מתחבר או מוחק חשבון.

השרת **לא** שומר את הקול, את התמונות מסרטון ההרצאה, את הטקסט שנקרא מהן, את
התמלולים, השאלות, התשובות והסיכומים או את תוכן התרגולים. כל אלה מעובדים רק כדי
לענות על הבקשה, ולא נכתבים למסד הנתונים, לדיסק או ליומני השרת.

## מה נשלח אל OpenAI

חברת OpenAI מעבדת את תוכן ההרצאה שלך כדי לספק את הכלים:

- קול מהלשונית שבחרת, במקטעים של עד 30 שניות, לצורך תמלול.
- תמונות מסרטון ההרצאה, אם "קריאת השקופיות והלוח" פעילה (פירוט בסעיף "קריאת
  השקופיות והלוח" בהמשך), כדי לקרוא את הטקסט שבהן.
- התמלול, השאלות שלך בצ'אט, נושאי התרגול ושאלות תרגול קודמות, כדי ליצור תשובות,
  סיכומים ושאלות תרגול.
- כל שאלת תרגול חדשה ואפשרויות התשובה שלה, יחד עם התמלול, כדי לבדוק את השאלה לפני
  שהיא מוצגת לך.
- כל סיכום חדש, יחד עם התמלול, כדי לבדוק אותו לפני שהוא מוצג לך.
- הזמן הנוכחי בסרטון, כשנשאלת שאלה בצ'אט, כשמתבקש סיכום או כשמתחיל תרגול בזמן
  שקריאת השקופיות והלוח פועלת, כדי שהתשובה תוכל להתייחס למה שמוצג על המסך.

השרת שולח את הבקשות האלה מחשבון OpenAI של מפתח התוסף. הוא לא שולח אל OpenAI את
כתובת האימייל שלך או את מזהה חשבון Google שלך. הוא כן שולח מזהה מגובב (לא האימייל
ולא מזהה המשתמש שלך), שעוזר ל-OpenAI לעשות שימוש חוזר בחלקים שמורים של בקשות
שחוזרות על עצמן. OpenAI מעבדת את הנתונים האלה לפי התנאים והמדיניות של ה-API שלה;
משך הזמן שבו OpenAI שומרת נתוני API, והשאלה אם היא משתמשת בהם לאימון, מתוארים
ב[מדיניות השימוש בנתוני API של OpenAI](https://developers.openai.com/api/docs/guides/your-data).
OpenAI ממוקמת בארצות הברית.

כתובת הדף, כותרת הדף, כתובת הסרטון ואורכו משמשים רק בתוך התוסף, כדי להבחין בין
הרצאות. הם לא נשלחים לשרת. הזמן הנוכחי בסרטון כן נשלח לשרת, וממנו אל OpenAI,
כמתואר ברשימה שלמעלה.

## קריאת השקופיות והלוח

בזמן שהרצאה מוקלטת וההגדרה "קריאת השקופיות והלוח" פעילה (היא פעילה כברירת מחדל),
התוסף מצלם תמונות מסרטון ההרצאה:

- **רק אזור הסרטון בלשונית המוקלטת.** התוסף לעולם לא מצלם לשוניות אחרות, חלונות
  אחרים או את שולחן העבודה שלך.
- **מתי:** התוסף מצלם לזיכרון יותר תמונות ממה שהוא שולח, רק כדי לזהות שינויים
  ולבחור איזו תמונה לשלוח. תמונה נשלחת בערך כשהשקופית או הלוח משתנים, לכל היותר
  כפעם בדקה בזמן כתיבה של המרצה, וכשהסרטון מושהה. תמונה מצולמת גם
  ממש לפני פתיחת הצ'אט, הסיכום או התרגול, ונשלחת כשנשאלת שאלה או כשמתבקשים סיכום
  או תרגול, אם מה שעל המסך עדיין לא נמצא בתמלול.
- **מה יש בתמונה:** לפני שתמונה נשלחת, היא נחתכת לגבולות הסרטון, והכפתורים
  והחלוניות של התוסף עצמו מכוסים. ייתכן שייכלל בה כל דבר שהאתר מציג מעל הסרטון
  (למשל פקדי הנגן או כתוביות). אנשים שנראים בסרטון, כמו המרצה או סטודנטים, מופיעים
  בתמונה.

התמונות נשלחות דרך השרת אל OpenAI כדי לקרוא את הטקסט שבשקופית או בלוח. השרת לא
שומר אותן: הן לא נכתבות למסד הנתונים, לדיסק או ליומני השרת. הטקסט שנקרא מתמונה
מתווסף לתמלול שבמחשב שלך, בשורות שמתחילות ב-"[Board mm:ss]" (הזמן בסרטון), ומשמש
כמו שאר התמלול, כולל בשאלות שלך בצ'אט, בסיכומים ובתרגולים.

כדי להפסיק זאת, יש לכבות את "קריאת השקופיות והלוח" בהגדרות התוסף. הכיבוי מפסיק
מיד את הצילום ואת השליחה של התמונות; הקלטת הקול נמשכת. הפעלה מחדש תחול בפעם הבאה
שתתחיל הקלטה באמצעות כפתור התוסף. ביטול ההסכמה לתנאי הפרטיות מפסיק כל הקלטה.

## אחסון השרת ויומנים

השרת ומסד הנתונים שלו מתארחים אצל Render בפרנקפורט, גרמניה (האיחוד האירופי). כל
התעבורה בין התוסף לשרת עוברת ב-HTTPS.

יומני השרת מתעדים פרטים טכניים של כל בקשה: השיטה (method), הכתובת בשרת, קוד הסטטוס,
זמן התגובה וכתובת ה-IP שלך. חלק משורות היומן כוללות גם את מזהה המשתמש הפנימי שלך
(למשל בזמן התחברות) ונתוני שימוש כמו שניות קול ומספר טוקנים; עבור תמונת לוח, גם את
גודלה בבתים, את סוג התוכן שנמצא בה ואת אורך הטקסט שנקרא ממנה. היומנים לעולם לא
כוללים קול, תמונות, תמלולים, שאלות, תשובות, כתובות אימייל או אסימונים. Render שומרת
את היומנים לזמן מוגבל ולאחר מכן מוחקת אותם.

## מה התוסף שומר במחשב שלך

התוסף שומר נתונים באחסון התוספים של Chrome במחשב שלך:

- **ההרצאה הנוכחית:** התמלול שלה (כולל הטקסט שנקרא מהשקופיות ומהלוח), היסטוריית
  הצ'אט שלך ופרטי ההרצאה (כתובת הדף, כותרת הדף, כתובת הסרטון ואורכו). הם נמחקים עם
  עצירת ההקלטה, עם סגירת הלשונית של ההרצאה, עם ביטול ההסכמה לתנאי הפרטיות בזמן
  הקלטה, עם התחלת הקלטה של הרצאה אחרת ואישור הפעולה, או עם מחיקת החשבון. אם Chrome
  נסגר בזמן הקלטה, הם נמחקים בפעם הבאה ש-Chrome מופעל.
- **מצב ההקלטה:** איזו לשונית מוקלטת, כדי שההקלטה תוכל להימשך לאחר ש-Chrome מפעיל
  מחדש את תהליך הרקע של התוסף. המידע נמחק עם עצירת ההקלטה, עם סגירת הלשונית של
  ההרצאה, עם ביטול ההסכמה לתנאי הפרטיות בזמן הקלטה או עם מחיקת החשבון. אם Chrome
  נסגר בזמן הקלטה, המידע נמחק בפעם הבאה ש-Chrome מופעל.
- **סוג השגיאה האחרונה שהוצגה:** איזה סוג של בעיית הקלטה או תמלול הוצג לך לאחרונה,
  כדי שאותה הודעה לא תוצג שוב ושוב. המידע נשמר לכל היותר עד סגירת הדפדפן, ונמחק
  קודם לכן כשהתמלול חוזר לפעול או כשההקלטה נעצרת או מתחילה מחדש.
- **החיבור שלך:** אסימון החיבור, תאריך התפוגה שלו וכתובת האימייל שלך. הם נמחקים
  עם ההתנתקות או עם מחיקת החשבון, או כשהשרת כבר לא מקבל את החיבור.
- **ההסכמה שלך לתנאי הפרטיות:** האם אישרת את תנאי הפרטיות. המידע נמחק אם ההסכמה
  מבוטלת בהגדרות.
- **ההגדרה "קריאת השקופיות והלוח":** האם כיבית או הפעלת אותה. היא נשמרת רק לאחר
  ששינית אותה.

הקול נשמר רק לזמן קצר בזיכרון, עד שהוא נשלח לתמלול. גם התמונות מסרטון ההרצאה נשמרות
רק בזיכרון: התמונות האחרונות, שמתוכן נבחרת התמונה לשליחה, מוחלפות בחדשות יותר
ונמחקות כשההקלטה נעצרת או כש"קריאת השקופיות והלוח" כבויה. הקול והתמונות לעולם לא
נשמרים בדיסק.

## שירותים אחרים שהתוסף טוען

- גופנים מ-**Google Fonts** (fonts.googleapis.com): לדף ההגדרות ולחלוניות שהתוסף מציג
  בדפי ההרצאות.
- סמלים מ-**cdnjs** (cdnjs.cloudflare.com): ערכת Font Awesome עבור אותן חלוניות.

השירותים האלה מקבלים מידע רגיל של בקשות אינטרנט, כמו כתובת ה-IP שלך ופרטי הדפדפן.
הם לא מקבלים את הקול, את התמונות, את התמלול, את תוכן הצ'אט, את האימייל או את
האסימונים שלך. הספרייה להצגת נוסחאות מתמטיות (KaTeX) כלולה בתוסף ולא טוענת דבר
מהאינטרנט.

## מה התוסף לא עושה

- הוא לא קולט מהמיקרופון או מהמצלמה שלך, אלא רק קול ותמונות של הסרטון מהלשונית
  שבחרת.
- הוא לא מוכר את הנתונים שלך, לא משתמש בהם לפרסום ולא משתף אותם עם סוחרי נתונים.
- הוא לא משתמש בשירותי ניתוח נתונים (analytics) או מעקב.
- אף אדם לא קורא את תוכן ההרצאות שלך. למפתח התוסף אין גישה אליו, כי השרת לא שומר
  אותו.

## מכסה יומית חינמית

כל חשבון מקבל בכל יום כמות חינמית של דקות תמלול, פעולות AI ותמונות לוח. המכסה
מתאפסת בחצות לפי שעון ישראל. כדי לאכוף אותה, השרת סופר את השימוש שלך כמתואר למעלה.

## מחיקת החשבון שלך

אפשר למחוק את החשבון באמצעות הכפתור "מחיקת החשבון" בהגדרות התוסף, או בשליחת אימייל
אל elbazmm7700@gmail.com מהכתובת שבה התחברת.

מחיקת החשבון מוחקת את רשומת המשתמש שלך, את כל החיבורים שלך, את היסטוריית השימוש
היומי שלך ואת ערכות התרגול שלך. הדבר היחיד שנשמר הוא נתוני השימוש של אותו יום,
כמתואר בסעיף "מה השרת שומר". לאחר שאותו יום מסתיים כבר לא נעשה בהם שימוש, והם
נמחקים בפעם הבאה שמשתמש כלשהו מתחבר או מוחק חשבון. יומני השרת וגיבויי מסד הנתונים של
ספק האחסון נמחקים כשתקופת השמירה הרגילה שלהם מסתיימת.

## הסרת התוסף

הסרת התוסף מוחקת את כל מה שהוא שמר במחשב שלך. החשבון שלך בשרת נשאר עד למחיקתו
(פירוט למעלה). חיבורים שכבר לא בשימוש פגים לאחר 30 יום.

## שימוש מוגבל (Limited Use)

השימוש של AI Lecture Assistant במידע שמתקבל מממשקי ה-API של Chrome עומד במדיניות
נתוני המשתמשים של חנות האינטרנט של Chrome (Chrome Web Store User Data Policy), כולל
דרישות השימוש המוגבל (Limited Use). המידע שלך משמש רק כדי לספק את יכולות התוסף
המתוארות כאן.

## שינויים במדיניות הזו

אם נוהלי הנתונים של התוסף ישתנו, המדיניות הזו תעודכן והתאריך שבראש המסמך ישתנה.

## יצירת קשר

לשאלות על המדיניות הזו או על הנתונים שלך, אפשר לשלוח אימייל אל
elbazmm7700@gmail.com.

</div>

---

# Privacy Policy for AI Lecture Assistant

Last updated: December 27, 2026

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
  deleted and created again. Once that day ends (Israel time), it is
  no longer used, and it is deleted the next time any user signs in or deletes
  an account.

The server does **not** store your audio, pictures of the lecture video, the
text read from them, transcripts, questions, answers, summaries or quiz
content. They are processed only to answer the request and
are not written to the database, to disk or to the logs.

## What is sent to OpenAI

OpenAI processes your lecture content to provide the features:

- Audio from the tab you chose, in chunks of up to 30 seconds, for
  transcription.
- Pictures of the lecture video, if "קריאת השקופיות והלוח" (Read slides and board) is on (see
  "Reading slides and the board" below), to read the text on them.
- The transcript, your chat questions, and quiz topics and earlier quiz
  questions, to create answers, summaries and practice questions.
- Each new practice question and its answer options, together with the
  transcript, to check the question before you see it.
- Each new summary, together with the transcript, to check it before you see it.
- The current playback time of the video, when you ask a chat question, request a
  summary or start a quiz while slide and board reading is active, so that the
  answer can refer to what is on the screen.

The server sends these requests with the developer's own OpenAI account. It
does not send your email or Google account ID to OpenAI. It does send a hashed
identifier (not your email or user ID) that helps OpenAI reuse cached parts of
repeated requests. OpenAI processes this data under its own API terms and
policies; how long OpenAI keeps API data, and whether it uses it for
training, is described in OpenAI's
[API data usage policy](https://developers.openai.com/api/docs/guides/your-data).
OpenAI is based in the United States.

The page address, page title, video address and video length are used only
inside the extension to tell lectures apart. They are not sent to the server.
The current playback time is sent to the server, and from it to OpenAI, as
described in the list above.

## Reading slides and the board

While a lecture is being recorded and the "קריאת השקופיות והלוח" (Read slides and board) setting is
on (it is on by default), the extension takes pictures of the lecture video:

- **Only the video area of the recorded tab.** It never takes pictures of
  other tabs, other windows or your desktop.
- **When:** the extension takes more pictures into memory than it sends, only to
  detect changes and choose which one to send. A picture is sent roughly when
  the slide or board changes, at most about once a minute while the lecturer is
  writing, and when you pause the video. A picture is also taken right before you open the chat, summary or quiz, and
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

To stop it, turn off "קריאת השקופיות והלוח" (Read slides and board) in the extension's settings.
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
  deleted when you stop the recording, when you close the lecture's tab, when
  you withdraw your privacy consent during a recording, when you start recording
  a different lecture and confirm, or when you delete your account. If Chrome
  was closed during a recording, they are deleted the next time Chrome starts.
- **Recording state:** which tab is being recorded, so recording can continue
  after Chrome restarts the extension's background process. It is deleted when
  you stop the recording, when you close the lecture's tab, when you withdraw
  your privacy consent during a recording, or when you delete your account. If
  Chrome was closed during a recording, it is deleted the next time Chrome
  starts.
- **The last error type shown:** which kind of recording or transcription
  problem you were last shown, so the same message is not repeated. It is kept
  at most until the browser is closed, and is deleted earlier when transcription
  works again or when recording stops or starts again.
- **Your session:** the session token, its expiry date and your email
  address. They are deleted when you sign out or delete your account, or when
  the server no longer accepts the session.
- **Your privacy consent:** whether you accepted the privacy terms. It is
  deleted if you withdraw consent in the settings.
- **The "קריאת השקופיות והלוח" (Read slides and board) setting:** whether you turned it off or on.
  It is stored only after you change it.

Audio is kept only briefly in memory until it is uploaded for transcription.
Pictures of the lecture video are also kept only in memory: the last few, to
choose which one to send, are replaced by newer ones and are dropped when the
recording stops or "קריאת השקופיות והלוח" (Read slides and board) is turned off. Neither audio nor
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

You can delete your account with the "מחיקת החשבון" (Delete account) button in the
extension's settings, or by emailing elbazmm7700@gmail.com from the address
you signed in with.

Deleting your account deletes your user record, all your sessions, your daily
usage history and your quiz sets. The only thing kept is the same-day usage
count described in "What the server stores". Once that day ends, it is no longer
used, and it is deleted the next time any user signs in or deletes an account.
Server logs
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
