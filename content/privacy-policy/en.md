# iHear Privacy Policy

**Effective date:** December 8, 2026
**Last updated:** December 8, 2026

## 1. Who we are

This policy covers iHear (website: https://www.ihearus.org; "iHear", "we").

The organization responsible for the personal data described in this policy is iHear Program; iHear Program is affiliated with CAPA-MC (a U.S. 501(c)(3) nonprofit organization).

**Contact:** please email ihearprogram@gmail.com.

## 2. What this policy covers

This policy explains what information we receive when you use https://www.ihearus.org and its pages, including the iHear Academy course pages, the online classroom and the administrators' console. It covers how we use that information, how long we keep it, and how it is deleted.

External services the site links to, such as Google Forms and the Stripe donation page, have their own privacy policies (see section 6).

## 3. What the site does today, and the data involved

### 3.1 Browsing the site

- **Language preference:** When you choose a language, the site stores an `ihear-lang` cookie in your browser for up to one year, and keeps the same setting in your browser's local storage. It is used only to show the language you chose.
- **No analytics or ad tracking:** The site does not use any web analytics, advertising or cross-site tracking tools.
- **Error reports:** When the code of an online classroom page or of the site's server fails, the site sends an error report to Sentry, used only to find and fix the problem. What a report contains, and what is filtered out before it is sent, is described in section 6.
- **Hosting and network providers:** The site is hosted on Vercel, and its database and files are kept on Supabase. To run their services and keep them secure, these providers process technical logs under their own policies, for example IP address, browser type and the time of each request.
- **Abuse prevention:** To stop forms, sign-in, the online classroom, error reports and console actions from being misused, the site hashes your IP address (for console actions, the administrator's email address) together with the name of the feature, using the site's secret key (HMAC-SHA256). It records only that hash and a short-term count of requests. **The raw IP address or email address is not stored.** The hash cannot be reversed directly, but someone holding the key could still find the original by trying values one by one, so we treat it as personal data. These records are **not deleted automatically** at present.

### 3.2 The iHear Academy course inquiry form

- **What we collect:** first name; last name (optional); email address; phone number (optional); preferred contact method; city or time zone (optional); the student's grade level; the subject; the session format; the preferred start date; available days and times (optional); and any message you add.
- **Why:** Only to answer your inquiry and arrange tutoring.
- **How it is handled:** The email service Resend sends the inquiry to iHear's team inbox. The site does **not** store inquiries in its database.
- **Retention and deletion:** Inquiry emails are kept in iHear's team inbox, and only iHear staff can read them; staff delete them when they are no longer needed. You can ask us at any time, using the contact in section 1, to delete your inquiry emails.

### 3.3 The tutor bio form

The "Submit your tutor bio" form only builds an email **in your own browser**. Your mail program sends it, or you copy it to the clipboard. The site neither receives nor stores this content.

Bios shown on the Team page are created by an administrator in the console, after the tutor has agreed to publication. If you want to change or unpublish your bio, tell us using the contact in section 1, and an administrator will change or unpublish it in the console.

### 3.4 Google Forms

Volunteer sign-up, tutoring requests and session feedback use Google Forms. Google collects and stores your answers for iHear, and Google's privacy policy also applies.

Responses are kept in iHear's Google account. Only iHear staff can see them, and they are used only to handle your sign-up, request or feedback; staff delete them when they are no longer needed. You can ask us, using the contact in section 1, to delete your responses.

### 3.5 Signing in with Google

- **Who signs in:** The site offers "Sign in with Google" for iHear administrators. Students and tutors do not sign in to use the online classroom (see section 5).
- **What we receive:** We request only Google's basic sign-in permissions (`openid`, `email`, `profile`). We receive your Google account identifier, name, email address and profile picture address.
- **How it is stored:**
  - This information is kept in an **encrypted sign-in cookie** in your browser for up to 30 days. Signing out clears the cookie.
  - Signing in also uses a few short-lived cookies: verification cookies for the sign-in flow (encrypted), a cookie that protects against forged requests (a random value and a hash, not encrypted), and a cookie that remembers which page to return to after sign-in (not encrypted).
  - The site does **not** create a database account for people who sign in.
- **Who gets access:** Any Google account can complete sign-in, but only administrator accounts that iHear has designated and enabled can use the console. For anyone else, the site keeps nothing beyond the sign-in cookie in their browser.
- **Administrators:** Administrators' email addresses are kept on the administrator list. Each change an administrator makes in the console is recorded in an activity log together with their email address. The activity log is used to trace changes made in the console. At present it is kept and is not deleted automatically; when an administrator account is disabled, its entry on the list and its log records are kept as well.
- **Why:** Only to confirm who you are and whether you may use the console.

### 3.6 Public content on the site

Stories, photos, events, resources and video links are uploaded and managed by iHear administrators. Before publishing a photo or story in which a person can be identified, iHear first obtains that person's consent, or, if the person is a minor, the consent of a parent or guardian. If you would like something removed, tell us using the contact in section 1, and we will remove it from the site.

YouTube videos in the gallery are embedded in YouTube's privacy-enhanced mode (youtube-nocookie.com). When you play a video, Google's and YouTube's policies apply.

### 3.7 Donations

The donation button opens Stripe's payment page. Stripe handles the payment. The iHear site never sees or stores your card details.

## 4. Google user data

This section covers data we obtain through Google APIs ("Google user data").

| Topic | What we do |
|---|---|
| **Access** | • **People who sign in:** basic profile only (identifier, name, email, picture address), through `openid`, `email` and `profile`.<br>• **Google Drive (`drive.file`):** granted only when an iHear administrator connects Drive in the console, with a Google account iHear designates, so that the site can store lesson recordings in a recordings folder in that account (section 5). This permission reaches only files the app creates, or a folder the user explicitly picks. **We never ask site visitors, students or parents for access to their Google Drive.** |
| **Use** | Only for sign-in and to decide what someone may do. `drive.file` is used only to store recordings in the folder iHear designates, and to check that folder (for example, that it still exists, who it is shared with, and the space left). |
| **Storage** | Sign-in data stays in the encrypted cookie in your browser, for up to 30 days. Administrators' email addresses are kept on the administrator list and in the activity log. The Drive authorization is encrypted with AES-256-GCM and kept in the site's database, never in pages or logs; stored with it are the authorizing Google account's email address (shown to administrators in the console), the administrator who connected it, the time and the folder. |
| **Sharing** | We do not give Google user data to third parties, except to providers that need it to run the service (section 6). We do not sell Google user data, and we do not use it for advertising. |
| **Deletion** | Signing out clears the sign-in cookie. Entries on the administrator list and in the activity log are not deleted automatically at present (section 7). An administrator can disconnect Drive in the console: the site then revokes its access at Google, and recordings already stored are not deleted. You can also remove iHear's access at any time under "Third-party connections" in your Google Account. |
| **Limited Use** | iHear's use and transfer of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements. |

## 5. The online classroom and lesson recording

iHear's online classroom is in use. Lessons are recorded; how this is announced is described under "Recording" below.

- **Entering a room:** Each room has one student link and one tutor link, which iHear gives to its students and tutors. Whoever opens a link types an English name and goes in. No sign-in is needed, and no email address, phone number or other details are asked for. The name is typed by the person; the site does not check who they are.
- **What the site records:** the name typed, when people entered and left the room, whom an administrator let in or asked to leave (with that administrator's email address), when each lesson started and ended, and the state of its recording. Links and the passes used to enter are kept only as hashes. These records are kept in the site's database (Supabase, Tokyo, Japan); in the site's console only iHear's administrators can see them. Your browser also keeps the room's link and your entry state, so that reloading the page brings you back to the same place.
- **Video:** Zoom (Video SDK) processes the lesson's audio and video. Inside Zoom, everyone sees the name typed at the door (a second person with the same name gets a letter such as B or C added), and Zoom's own records include that name. Whoever enters with the tutor link has host rights in Zoom, for example to open Zoom's whiteboard or to start or stop the recording.
- **Chat and whiteboard:** The room's public chat (with each sender's name) and the site's own whiteboard are held in the site's database for a short time. By design, the chat is deleted when the lesson ends and the whiteboard 24 hours after it ends; after that, neither is shown to anyone again. A scheduled clean-up runs every 10 minutes and deletes expired content from the database. There are no private messages. The site's own whiteboard is not part of the recording.
- **Recording:** When a room is set to record, the page before entering says "This lesson is recorded automatically and saved to iHear's Google Drive.", and the room shows "Recording"; no separate consent box is ticked. When a second person enters the lesson, Zoom starts a cloud recording automatically; it stops when the lesson ends, when everyone has left, or when someone with host rights stops it. The recording is one video made by Zoom, with the lesson's video, audio and shared screens.
- **Where recordings go:** First into Zoom's cloud recording storage, then the site stores them in the Google Drive folder iHear designates (in folders by month and room). The site checks that this folder is not open to "anyone with the link" or to a whole domain. File names are made of the date, the room's name, the start time and the part number, never anyone's name. The site does not delete Zoom's copy today; Zoom keeps it as the Zoom account's settings say.
- **Emails to staff:** When a recording or its filing has a problem, and once a day as a summary, the site emails the staff iHear designates, through Resend. These emails give the room's name, the lesson's time and the recording's state, never a student's name, a link or a file name. Their text is also kept in the site's database.
- **Retention and deletion:** Recordings (the copies in Google Drive and in Zoom's cloud), classroom records (including the names typed) and the records of emails to staff are not deleted automatically at present; iHear decides when to delete them. Deleting a room does not delete its records or recordings. If you would like recordings or records about you or your child deleted, tell us using the contact in section 1; we will handle it and reply to you.
- **Not wanting to be recorded:** If you do not want to be recorded, tell us before the lesson using the contact in section 1. We can turn off recording for that room, or discuss other arrangements with you. What has already been recorded can be deleted at your request.

## 6. Service providers

| Provider | Purpose | Where the data is |
|---|---|---|
| Vercel | Website hosting | The site's server code runs in the United States |
| Supabase | Database (including the online classroom's records), file storage for the site | Database in Tokyo, Japan |
| Resend | Sending course inquiry emails, and the online classroom's emails to staff | As Resend publishes |
| Google | Sign-in; Google Forms; Cloud Translation, which administrators use to translate site content; Drive (lesson recordings) | As Google publishes |
| GitHub | Storing encrypted database backups | As the provider publishes |
| Zoom | Online classroom video and recording | As Zoom publishes |
| Sentry | Error reports: when the code of an online classroom page or of the site's server fails, the error message, where in the code it failed, the browser type and the page path without its key are sent, only to find and fix the problem. Link keys, email addresses and similar content are filtered out before sending; no lesson audio or video is included, and the visitor's IP address is not passed to Sentry (reports are relayed by this site's server) | United States |
| Stripe | Donation payment page | As Stripe publishes |

The providers above may process or store data outside Taiwan, for example in the United States and Japan. We use these providers to deliver the features described above.

## 7. Retention and deletion

| Data | Current practice |
|---|---|
| Language cookie | Up to one year; you can clear it at any time |
| Sign-in cookie | Up to 30 days; cleared when you sign out |
| Abuse-prevention hashes | Not deleted automatically at present |
| Inquiry emails | Kept in iHear's team inbox; staff delete them when they are no longer needed, and you can ask for deletion |
| Administrator list, activity log | Kept at present, not deleted automatically; kept after an administrator account is disabled |
| Database backups | Encrypted. As currently configured, daily backups are kept for 35 days and weekly backups for 90 days, and the backup service deletes them when they expire. The daily backups do not include classroom data; the weekly backups do, for example the names typed, lesson and recording records, and the encrypted Drive authorization. |
| Online classroom and recordings | Recordings and classroom records are not deleted automatically today, and you can ask for deletion; for chat and whiteboard, see section 5. |

## 8. Security

- The site is served over HTTPS only.
- Backups are encrypted.
- Only administrators can use the console.
- Keys are kept in the host's environment variables marked Sensitive (unreadable once created); the Drive authorization is encrypted in the database. Neither appears in pages or in the public source code.
- The recordings folder is never open to "anyone with the link" or to a whole domain.

No method is completely secure.

## 9. Children and students

iHear's services include students, some of whom may be minors.

What the site handles about students today:
- The site's FAQ says the tutoring program welcomes students of all ages, from elementary school through high school and beyond.
- The course inquiry form asks the person filling it in for their own contact details and the student's grade level; it has no field for the student's name.
- Tutor bios on the Team page are published only after publication consent has been recorded.
- The site does not ask students to sign in with Google.
- The online classroom records the lesson's video and audio, and students may be minors. Students enter a room with an English name only, without signing in (section 5).

Before a lesson, the page before entering says that the lesson is recorded, and the room shows "Recording"; students do not give an email address or phone number, and do not sign in. Parents or guardians who have questions about the recording or their child's data, or who want their child not to be recorded or want what has been recorded deleted, can contact us using the contact in section 1.

## 10. Your rights

Using the contact in section 1, you can ask to find out about, review, obtain a copy of, correct, stop the use of, or delete the personal data we keep about you. We will handle your request after confirming who you are, and reply with the outcome.

## 11. Changes to this policy

When we update this policy, we will show the new effective date on this page.
