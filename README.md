# WhatsApp Good Morning Sender

A local Node.js + Express web dashboard for uploading a **"Good Morning"** photo (`JPG`, `PNG`, `WEBP`), managing a saved list of WhatsApp contacts and groups, personalizing captions with `{name}` fallback handling, and sending immediately or on a schedule with built-in anti-ban safeguards.

---

## Features

- **WhatsApp Web Multi-Device Auth:** Pair once via QR code right in the browser UI; session persists locally in `.wwebjs_auth/` (git-ignored).
- **Image Upload & Preview:** Drag-and-drop or browse `JPG`, `PNG`, and `WEBP` images (verified by extension, MIME type, and file magic bytes), with a recent uploads switcher.
- **Contact & Group Management:** Fetches your existing WhatsApp contacts and group chats, lets you search/filter (`All`, `Contacts`, `Groups`, `Selected`), and persists your saved recipient list in `data/recipients.json`.
- **Caption Personalization & Fallback:** Supports `{name}` placeholders. If a contact has no saved name (or only a phone number) or a group has no name, `{name}` either omits cleanly without broken punctuation (`"Good Morning, {name}!"` &rarr; `"Good Morning!"`) or substitutes a custom fallback word.
- **Three Trigger Modes:**
  1. **Send Now:** Immediate queued dispatch with live progress and a **Stop Queue** button.
  2. **One-Time Schedule:** Schedule a specific future date/time (persisted across restarts).
  3. **Recurring Daily Schedule:** Automatic daily morning send (`node-cron` in your device's local timezone) using a chosen or active image and your saved recipients.
- **Anti-Ban Safeguards:**
  - Randomized **15–45 second** delays between messages (strict minimum floor of **10s** enforced).
  - Randomized **batch cool-down pauses** (**60–120s** after every **8–12** messages).
  - **Transient-only retries** (1–2 retries on temporary network/session errors; never retries invalid numbers, blocks, or group permission failures).
  - Concurrency lock preventing overlapping runs, plus persistent `Sent` / `Failed` delivery logs.

---

## Prerequisites

Install these on the target device before setting up the project:

- **Node.js 20+** (LTS recommended, includes `npm`) &mdash; download from [nodejs.org](https://nodejs.org/)
- **Git** (optional if downloading the repository as a ZIP from GitHub)
- **Google Chrome, Microsoft Edge, or Chromium** *(optional fallback if Puppeteer's bundled Chromium download is blocked or fails to launch)*

---

## Installation & Setup (Any Device)

1. **Clone the repository** (or download & extract the ZIP from GitHub) and open a terminal inside the project folder:
   ```bash
   git clone https://github.com/chauhanmanan03-engg/whatsapp-morning-sender.git
   cd whatsapp-morning-sender
   ```
2. **Install dependencies:**
   ```bash
   npm install
   ```
   *(Runtime folders `data/` and `uploads/` are created automatically on first run.)*
3. ***(Optional)* Configure environment variables** by copying `.env.example` to `.env` if you want to customize the port, upload limit, rate-limiting defaults, or browser path:
   - **Windows (PowerShell):**
     ```powershell
     Copy-Item .env.example .env
     ```
   - **macOS / Linux:**
     ```bash
     cp .env.example .env
     ```
   > **Note on Chromium:** `whatsapp-web.js` uses Puppeteer. If Puppeteer's bundled Chromium fails to download or launch, the app automatically falls back to your installed Chrome/Edge/Chromium, or you can set `PUPPETEER_EXECUTABLE_PATH` in `.env` (see `.env.example` for Windows, macOS, and Linux examples).
4. **Start the local server:**
   ```bash
   npm start
   ```
5. **Open the dashboard in your browser:**
   `http://127.0.0.1:3000`
6. **Link your WhatsApp account:** On first launch, a **QR code** appears on the dashboard. On your phone, open **WhatsApp &rarr; Linked Devices &rarr; Link a Device** and scan it.
7. **Pick recipients:** Once connected, your contacts and groups sync automatically. Select your recipients and click **Save Recipient List**.

---

## Running Reliably Every Morning

Because `.wwebjs_auth/` holds an active Chromium browser profile, **only one process should run the WhatsApp Web client at a time**.

### On Windows (Task Scheduler)

#### Option A: Auto-Start the Dashboard at Windows Login (Recommended)
Keep the dashboard running in the background so both the in-app **Daily Schedule** and **One-Time Schedules** fire automatically:

1. Find your Node.js path and project folder path in PowerShell:
   ```powershell
   where.exe node
   pwd
   ```
2. Press `Win + R`, type `taskschd.msc`, and press Enter (**Task Scheduler**).
3. Click **Create Task...** (right pane) and name it `WhatsApp Morning Sender Server`.
4. Under **General**, select **Run only when user is logged on**.
5. Under **Triggers**, click **New...** &rarr; Begin the task: **At log on**.
6. Under **Actions**, click **New...**:
   - **Program/script:** `<your-node-path>` (for example `C:\Program Files\nodejs\node.exe`)
   - **Add arguments:** `src\server.js`
   - **Start in:** `<path-to-your-whatsapp-morning-sender-folder>`
7. Under **Conditions**, uncheck *"Start the task only if the computer is on AC power"* if using a laptop.
8. Click **OK** to save. Whenever your PC is awake at your configured morning time, the in-app Daily Schedule runs automatically.

#### Option B: Trigger a Send via Windows Task Scheduler (`cli-trigger.js`)
If you prefer Windows Task Scheduler to control the exact morning trigger time (while the server is already running from Option A or `npm start`):

1. Create a second Task Scheduler task scheduled **Daily** at your chosen morning time (e.g., `7:30 AM`).
2. Under **Actions**:
   - **Program/script:** `<your-node-path>` (for example `C:\Program Files\nodejs\node.exe`)
   - **Add arguments:** `src\cli-trigger.js` *(triggers the configured Daily Schedule)* or `src\cli-trigger.js --active` *(sends the currently active uploaded image to your saved recipients)*
   - **Start in:** `<path-to-your-whatsapp-morning-sender-folder>`

> **Important:** Ensure your Windows sleep settings don't put the PC to sleep before the scheduled morning time (or enable *"Wake the computer to run this task"* under Task Scheduler &rarr; Conditions).

### On macOS / Linux

You can keep the server running in the background with a process manager such as `pm2` (or `systemd` / `launchd`), and let the built-in **Daily Schedule** send automatically:

```bash
npm install -g pm2
pm2 start src/server.js --name whatsapp-morning-sender
pm2 save
```

Or, while the server is running, trigger a send from `cron` via:
```bash
npm run trigger
```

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
