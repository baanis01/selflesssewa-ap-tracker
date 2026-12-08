# Selfless Sewa: Volunteer AP Tracker

Volunteers reshare the NGO's post to their story and tag **@selflesssewa._volunteer**.
Instagram sends a webhook, and this function adds **+1 AP per volunteer per day** to a Google Sheet.

---

## 1. Google Sheet

Create a new Google Sheet with **three tabs** (names must match exactly):

**Volunteers**

| A: Name | B: Link Code | C: IG User ID | D: Total AP |
|---|---|---|---|
| Aman | LINK-AMAN | *(leave empty, filled automatically)* | `=IF(C2="","",COUNTIF(Log!D:D,C2))` |

- Fill in Name and a unique Link Code for each volunteer. Copy the D2 formula down.
- Format column C as **Plain text** (Format → Number → Plain text).

**Log**: header row only: `Date | Timestamp | Name | IG User ID | Message ID`

**Unlinked**: header row only: `Timestamp | IG User ID | Type`
(Shows people who tagged the tracker but haven't linked yet.)

Copy the Sheet ID from the URL: `docs.google.com/spreadsheets/d/<SHEET_ID>/edit`

## 2. Google service account (lets the code write to the sheet)

1. console.cloud.google.com → create a project → enable **Google Sheets API**.
2. IAM & Admin → Service accounts → Create → then Keys → Add key → **JSON**. A file downloads.
3. In your Sheet, click **Share** and add the service account's email (`...@...iam.gserviceaccount.com`) as **Editor**.

## 3. Values you need from Meta

- **APP_SECRET**: developers.facebook.com → your app → App settings → Basic → App secret
- **IG_ACCESS_TOKEN**: the system-user token you generated
- **IG_ACCOUNT_ID**: Business settings → Instagram accounts → click the tracker → copy its ID
- **VERIFY_TOKEN**: make up any random string (e.g. `sewa-ap-7f3k2`)

## 4. Deploy to Vercel

1. Push this folder to a new GitHub repo. You can upload the files through github.com in a browser.
2. vercel.com → Add New → Project → import the repo → Deploy.
3. Project → Settings → **Environment Variables**: add every variable from `.env.example`.
   - For `GOOGLE_SERVICE_ACCOUNT_JSON`, paste the **entire** JSON file contents.
4. Redeploy so the variables take effect.

Your webhook URL: `https://<project>.vercel.app/api/ig-webhook`

## 5. Connect the webhook in Meta

1. In the developer dashboard → your Instagram use case → **Configure webhooks**:
   - Callback URL: the URL above
   - Verify token: your `VERIFY_TOKEN`
   - Click **Verify and save**, then subscribe to the **messages** field.
2. Subscribe the tracker account to the app (run once, from any terminal):

```bash
curl -X POST "https://graph.facebook.com/v24.0/<IG_ACCOUNT_ID>/subscribed_apps" \
  -d "subscribed_fields=messages" \
  -d "access_token=<IG_ACCESS_TOKEN>"
```

You should get `{"success":true}`.

## 6. Test

1. Add a friend's Instagram as an **Instagram Tester** (App roles → Roles) and have them accept the invite.
2. Add them to the Volunteers tab with a code, e.g. `LINK-TEST`.
3. They DM `LINK-TEST` to the tracker. Their IG User ID should appear in column C, and they get a reply.
4. They post a story tagging @selflesssewa._volunteer. A row should appear in **Log**, and their Total AP becomes 1.

If nothing happens, check Vercel → your project → **Logs**.

## How the rules work

- One AP per volunteer per day (IST). Extra mentions that day are ignored.
- Meta's retries are de-duplicated by message ID.
- Untagged reshares can't be seen, so volunteers **must tag** the tracker.
- Private accounts must **follow** the tracker for their mentions to arrive.
- To award or remove AP by hand, add or delete rows in **Log**. Total AP updates automatically.

## Going live

Until the app is published, only accounts with roles on the app (testers) trigger events.
To open it to all volunteers you need App Review for `instagram_manage_messages` and a **verified business portfolio**, which needs the NGO's registration documents.
