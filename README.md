# Crewline: Smart HRMS

**People · Time · Pay.** Attendance, leave, tasks and payroll for small teams, with **face check-in**, **geofencing**, real **payslips** and a **desktop time tracker**.

**Live demo: [getcrewline.vercel.app](https://getcrewline.vercel.app)**. On the sign-in page, click **Admin**, **HR** or **Employee** to try the demo company. It has a dozen people, two months of attendance and payroll, leave requests and tasks. The demo resets every night, so feel free to click around.

| Demo login | Email | Password |
|---|---|---|
| Admin | admin@crewline.io | admin123 |
| HR | hr@crewline.io | hr1234 |
| Employee | arjun@crewline.io | employee123 |

![Admin dashboard](docs/screenshots/dashboard.png)

## Features

| Area | What it does |
|---|---|
| **Face check-in** | The camera waits for exactly one centred face, then asks for **two random gestures** (blink, turn left, turn right). A printed photo or a pre-recorded video can't follow them. The browser sends 128-number face signatures, never photos, and the **server** compares them with the employee's enrolled face. Repeated failures lock check-in for a few minutes. |
| **Geofencing** | The server checks the GPS position against the employee's office zone with the haversine distance, allowing a little GPS error at the edge. Zones are drawn on a map (click to place, slider for the radius). |
| **Verification log** | Every attempt, passed or rejected, is kept with its distance and face score, so HR can spot proxy punches. |
| **Attendance** | Late arrivals (shift start + grace), half days, lunch and short breaks, worked hours and overtime. Staff can ask HR to fix a missed punch. Exports to Excel and PDF. |
| **Leave** | Casual, sick, earned, unpaid and comp-off leave, with half days, yearly quotas, carry-forward and balance checks. Sundays, holidays and the company's Saturdays off are skipped. |
| **Payroll** | Monthly runs from attendance. Salary is pro-rated by payable days, then PF, professional tax and **income tax (TDS, new regime)** are deducted. HR can add a bonus or deduction per person, review the draft and publish it. Each employee gets an **emailed PDF payslip**, which also shows PAN, UAN, the masked bank account and leave left. |
| **Tasks** | Admin, HR and team leads assign tasks with priority, due date and estimate. Time is logged from the desktop tracker. |
| **Desktop tracker** | An Electron app (Windows, Linux) in `tracker/`. While someone is checked in it sends heartbeats, takes a screenshot every 15 minutes on Windows, starts a break after 6 idle minutes, and logs time to the current task. It updates itself. |
| **Live map** | Where each person checked in today: on site, late, on a break, checked out. |
| **Notice board** | Announcements, plus automatic posts for birthdays, work anniversaries, new joiners and holidays. |
| **Activity history** | Who changed what and when: salaries, roles, attendance edits, leave decisions, payroll and settings. |
| **Sign-in** | Email and password, or **Sign in with Google**. Admins get an emailed two-step code. Staff can join by company email domain or invite link, and HR approves them. |
| **Multi-company** | Each registered company has its own people, policy, logo, timezone and data. |
| **UI** | A soft (neumorphic) design with light and dark themes. It works down to phone width and installs as an app (PWA). An Android app is in `mobile/` (Capacitor). |

<table>
  <tr>
    <td><img src="docs/screenshots/payslip.png" alt="Payslip"></td>
    <td><img src="docs/screenshots/payroll.png" alt="Payroll run"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/attendance.png" alt="Attendance with a fix request"></td>
    <td><img src="docs/screenshots/live-map.png" alt="Live map"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/tasks.png" alt="Tasks with tracked time"></td>
    <td><img src="docs/screenshots/dashboard-dark.png" alt="Dark theme"></td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/phone-dashboard.png" alt="Phone: home" width="240">
  <img src="docs/screenshots/phone-punch.png" alt="Phone: punch in" width="240">
  <img src="docs/screenshots/phone-payslips.png" alt="Phone: payslips" width="240">
</p>

## Tech stack

- **Web app:** React 18 + Vite, React Router, face-api.js (TensorFlow.js) running in the browser, Leaflet + OpenStreetMap
- **API:** Node.js + Express 5, JWT sessions, PDFKit for payslips, Nodemailer
- **Database:** PostgreSQL on [Neon](https://neon.tech) (any Postgres works; a local embedded one is included for development)
- **Hosting:** Vercel (API as a serverless function, cron jobs, Blob storage for files) and a frontend copy on Firebase Hosting
- **Desktop / mobile:** Electron with electron-updater; Capacitor for Android

## Run it locally

```bash
npm run setup                       # installs root, server and client dependencies
cp server/.env.example server/.env  # works as is with the local Postgres; for Neon, set DATABASE_URL
npm run seed                        # creates the tables and the demo company
npm run dev                         # local Postgres, API on :4000, web app on :5173
```

Open http://localhost:5173 and use the demo logins above. `npm run demo:reset --prefix server` refills the demo company with fresh sample data.

The demo's "Head Office" zone is in Ahmedabad. To check in from somewhere else, move it under **Geofences → Use my location**, or turn geofencing off in **Settings**.

### Environment (`server/.env`)

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string (Neon: `?sslmode=require`) |
| `JWT_SECRET` | Long random string used to sign sessions |
| `APP_TIMEZONE` | Default timezone for new companies (each company can set its own) |
| `APP_URL` | Public address of the app, used in emails and the Google sign-in callback |
| `FACE_MATCH_THRESHOLD` | Highest average face distance that counts as a match. Lower is stricter. Default `0.45`. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | Outgoing email: payslips, invites, sign-in codes, daily attendance logs |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Sign in with Google (an OAuth "Web application" client) |
| `CRON_SECRET` | Sent by Vercel to the cron routes in `vercel.json` |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob store for documents, tracker screenshots and the tracker installers |

## Deploying

`vercel deploy --prod` runs the API from `api/index.js` as a serverless function and serves the React build. Both run in Singapore (`sin1`), next to the Neon database. The schema migrates itself on the first request. The cron jobs in `vercel.json` send the after-midnight attendance emails and reset the demo company every night.

`npm run deploy:firebase` builds the client against the Vercel API and puts a copy on Firebase Hosting.

On your own server, `npm run build && npm start` makes Express serve `client/dist` and the API on `PORT`. Camera and GPS only work over **HTTPS** (or on `localhost`).

## Project layout

```
server/src/
  schema.sql         Postgres schema (applied automatically)
  routes/            auth, google, employees, attendance, leaves, payroll, tasks, tracker, live, board, admin
  payroll.js         monthly summary and payslip maths;  incomeTax.js  TDS (new regime)
  payslipPdf.js      payslip PDF;  payslipEmail.js  payslip emails
  demoReset.js       rebuilds the demo company (nightly cron, `npm run demo:reset`)
client/src/
  face.js            face models, detection and liveness signals
  components/        FaceCapture, PayslipView, FenceMap, Layout, UI kit
  pages/             Dashboard, Punch, Attendance, Leaves, Tasks, Payroll, Employees, Reports, Settings, ...
tracker/             Electron desktop tracker
mobile/              Capacitor Android app
```

## Security notes

- The server, not the browser, decides whether a punch passes the face match and the geofence. Every attempt is logged.
- Random gestures stop printed photos and replayed videos of a still face, but not a determined attacker with a live deepfake or a spoofed GPS position. For more, add a server-side liveness model, device attestation, and mock-location detection in the mobile app.
- No face photos are stored, only face signatures. Bank account numbers are shown in full only to HR, admins and the employee; payslips show the last 4 digits.
- An employee can enroll their own face once. Re-enrolling needs HR or an admin.
- The public demo company never sends email.

## License

[MIT](LICENSE) © 2026 Utsav Mewada
