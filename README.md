# NerdPool (Google Sheets + Apps Script)

A lightweight, mobile-friendly carpool schedule tracker built on **Google Sheets + Google Apps Script**, migrated from the original Flask + SQLite NerdPool app.

## Features
- **Schedule view**: Switch carpools, pick any date, set daily roles (`Driver`, `Rider`, `Off`), see live credit balances, and get smart driver suggestions.
- **History view**: 1-row-per-day grid (`Date | Member 1 | Member 2 | ...`) with date filters, one-tap jump to any day's schedule, and per-member `D / R / O` counts.
- **Google Sign-In**: Authenticated via each member's Google account (`executeAs: USER_ACCESSING`, `access: ANYONE`).
- **Sheet-based Admin**: Add or update carpools, members, memberships, and audit rows directly in Google Sheets — no separate admin UI needed.

## Credit & Rotation Rules
- Only days `<= today` with **exactly 1 driver** count toward credits (future days and 0-driver / multi-driver days are ignored).
- **Driver**: `+1` per rider. **Rider**: `-1`. **Off**: `0`.
- When no driver is selected yet and at least 2 members are active, suggests the active member with the lowest credit balance prior to the selected date (breaking ties alphabetically starting after the previous driver).

---

## Google Sheet Structure

Create (or reuse) a Google Sheet with these 4 tabs:

| Tab | Columns |
|---|---|
| `carpools` | `id`, `name`, `active` |
| `members` | `id`, `email`, `display_name`, `member_key`, `active` |
| `carpool_memberships` | `carpool_id`, `member_id`, `display_name`, `member_key`, `active` |
| `np_data` | `day`, `carpool_id`, `member_id`, `role`, `update_user`, `update_ts` |

### Migrating Data from SQLite (`np_data.db`)
Place `np_data.db` in the repo root (gitignored) and run:
```bash
python scripts/export_carpool_diem.py
```
*(Pass `--all-carpools` to export every carpool instead of just `Carpool Diem`.)*

Import the 4 generated CSV files in `export/` into their matching Google Sheet tabs (**File → Import → Replace current sheet**):
1. `export/carpools.csv` → `carpools`
2. `export/members.csv` → `members` *(then replace the placeholder emails with each member's real Google email)*
3. `export/carpool_memberships.csv` → `carpool_memberships`
4. `export/np_data.csv` → `np_data` *(tip: format column A `day` as **Plain text** so Sheets preserves `YYYY-MM-DD`)*

---

## Deployment (`clasp` + Apps Script)

1. Ensure `.clasp.json` points to your container-bound Apps Script `scriptId` (found in your Google Sheet under **Extensions → Apps Script → Project Settings**).
2. Push code to Apps Script:
   ```powershell
   clasp.cmd push
   ```
3. In the Apps Script editor, click **Deploy → Manage deployments** (or **New deployment** → **Web app**):
   - **Execute as:** `User accessing the web app`
   - **Who has access:** `Anyone with Google account`
4. **Share the Google Sheet** with every active carpool member as an **Editor** (required because the web app reads/writes the Sheet as the signed-in user).
5. The first time each member opens the Web App URL, they click through Google's one-time consent screen (**Advanced → Go to NerdPool → Allow**).

---

## Managing Carpools & Members Later
- **Add a new member**: Add a row to `members` (with their Google email and `active = 1`), add a row to `carpool_memberships` linking them to a `carpool_id`, and share the Sheet with them as **Editor**.
- **Add a new carpool**: Add a row to `carpools` (next `id`, `name`, `active = 1`) and link members in `carpool_memberships`. Any user belonging to 2+ active carpools automatically gets a carpool switcher dropdown in the navbar.
- **Deactivate a carpool or member**: Set `active` to `0` (keeps historical data intact).

---

## Local Verification
Run the unit and live-data parity tests against `Code.js`:
```bash
node tests/verify_engine.js
```
