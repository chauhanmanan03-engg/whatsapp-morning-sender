# WhatsApp Good Morning Sender

A local Node.js + Express web dashboard for uploading a **"Good Morning"** photo (`JPG`, `PNG`, `WEBP`), managing a saved list of WhatsApp contacts and groups, personalizing captions with `{name}` fallback handling, and sending immediately or on a schedule with built-in anti-ban safeguards.

---

## Features

- **WhatsApp Web Multi-Device Auth:** Pair once via QR code right in the browser UI; session persists in `.wwebjs_auth/` (git-ignored).
- **Image Upload & Preview:** Drag-and-drop or browse `JPG`, `PNG`, and `WEBP` images (verified by extension, MIME type, and file magic bytes), with a recent uploads switcher.
- **Contact & Group Management:** Fetches your existing WhatsApp contacts and group chats, lets you search/filter (`All`, `Contacts`, `Groups`, `Selected`), and persists your saved recipient list in `data/recipients.json`.
- **Caption Personalization & Fallback:** Supports `{name}` placeholders. If a contact has no saved name (or only a phone number) or a group has no name, `{name}` either omits cleanly without broken punctuation (`"Good Morning, {name}!"` &rarr; `"Good Morning!"`) or substitutes a custom fallback word.
- **Three Trigger Modes:**
  1. **Send Now:** Immediate queued dispatch with live progress and a **Stop Queue** button.
  2. **One-Time Schedule:** Schedule a specific future date/time (persisted across restarts).
  3. **Recurring Daily Schedule:** Automatic daily morning send (`node-cron` in local Windows timezone) using a chosen or active image and your saved recipients.
- **Anti-Ban Safeguards:**
  - Randomized **15–45 second** delays between messages (strict minimum floor of **10s** enforced).
  - Randomized **batch cool-down pauses** (**60–120s** after every **8–12** messages).
  - **Transient-only retries** (1–2 retries on temporary network/session errors; never retries invalid numbers, blocks, or group permission failures).
  - Concurrency lock preventing overlapping runs, plus persistent `Sent` / `Failed` delivery logs.

---

## Prerequisites

- **Windows 10 / 11**
- **Node.js 20+** (verified with Node `v26.x`)

---

## Setup & First Run

1. Open PowerShell in the project directory:
   ```powershell
   cd C:\Users\Dell\.gemini\antigravity\scratch\whatsapp-morning-sender
   ```
2. Install dependencies:
   ```powershell
   npm install
   ```
3. *(Optional)* Copy `.env.example` to `.env` if you want to customize the port or defaults:
   ```powershell
   Copy-Item .env.example .env
   ```
   > **Note on Chromium:** `whatsapp-web.js` uses Puppeteer. If Puppeteer's Chromium download is blocked or fails to launch, uncomment `PUPPETEER_EXECUTABLE_PATH` in `.env` and point it to your installed Chrome or Microsoft Edge (`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`).
4. Start the local server:
   ```powershell
   npm start
   ```
5. Open your browser to:
   `http://127.0.0.1:3000`
6. On first launch, a **QR code** appears on the dashboard. On your phone, open **WhatsApp &rarr; Linked Devices &rarr; Link a Device** and scan it.
7. Once connected, your contacts and groups will sync automatically. Select your recipients and click **Save Recipient List**.

---

## Running Reliably Every Morning on Windows

Because `.wwebjs_auth/` holds an active Chromium browser profile, **only one process should run the WhatsApp Web client at a time**. Choose either approach below:

### Option A: Auto-Start the Dashboard at Windows Login (Recommended)
Keep the dashboard running in the background so both the in-app **Daily Schedule** and **One-Time Schedules** fire automatically:

1. Press `Win + R`, type `taskschd.msc`, and press Enter (**Task Scheduler**).
2. Click **Create Task...** (right pane) and name it `WhatsApp Morning Sender Server`.
3. Under **General**, select **Run only when user is logged on**.
4. Under **Triggers**, click **New...** &rarr; Begin the task: **At log on**.
5. Under **Actions**, click **New...**:
   - **Program/script:** `C:\Program Files\nodejs\node.exe` *(confirm with `where.exe node`)*
   - **Add arguments:** `src\server.js`
   - **Start in:** `C:\Users\Dell\.gemini\antigravity\scratch\whatsapp-morning-sender`
6. Under **Conditions**, uncheck *"Start the task only if the computer is on AC power"* if using a laptop.
7. Click **OK** to save. Whenever your PC is awake at your configured morning time, the in-app Daily Schedule runs automatically.

### Option B: Trigger a Send via Windows Task Scheduler (`cli-trigger.js`)
If you prefer Windows Task Scheduler to control the exact morning trigger time (while the server is already running from Option A or `npm start`):

1. Create a second Task Scheduler task scheduled **Daily** at your chosen morning time (e.g., `7:30 AM`).
2. Under **Actions**:
   - **Program/script:** `C:\Program Files\nodejs\node.exe`
   - **Add arguments:** `src\cli-trigger.js` *(triggers the configured Daily Schedule)* or `src\cli-trigger.js --active` *(sends the currently active uploaded image to your saved recipients)*
   - **Start in:** `C:\Users\Dell\.gemini\antigravity\scratch\whatsapp-morning-sender`

> **Important:** Ensure your Windows sleep settings don't put the PC to sleep before the scheduled morning time (or enable *"Wake the computer to run this task"* under Task Scheduler &rarr; Conditions).

---

## Verification & Testing Steps

1. **Session Persistence:** After scanning the QR code once, stop the server (`Ctrl+C`) and run `npm start` again. Confirm the dashboard reconnects without asking for a new QR scan.
2. **Test Send:** Upload a sample `JPG`/`PNG`/`WEBP` image, select only 1–2 safe test contacts (such as your own secondary number or a private test group), and click **Send Now to Selected**. Verify the live progress countdown and `Sent` entry in **Delivery Logs**.
3. **Test Unit Suite:** Run `npm test` to verify caption fallback formatting, safety floor clamping, and transient/permanent error classification.

---

## Account Safety Best Practices

- Keep your daily recipient list focused (15–40 known contacts/groups who expect your messages).
- Do not lower the delay below the 10s safety floor (keep the default **15–45s** and **8–12** batch pauses).
- Avoid sending identical unsolicited broadcasts to strangers—WhatsApp blocks/reports from recipients are the fastest way to trigger account restrictions.
