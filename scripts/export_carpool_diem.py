"""
Export Carpool Diem data from NerdPool's SQLite np_data.db into 4 CSV files
ready to import into the Google Sheet tabs:
  - export/carpools.csv
  - export/members.csv
  - export/carpool_memberships.csv
  - export/np_data.csv

Usage:
  python scripts/export_carpool_diem.py
  python scripts/export_carpool_diem.py --carpool "Carpool Diem"
  python scripts/export_carpool_diem.py --all-carpools
"""

import argparse
import csv
import os
import sqlite3
from pathlib import Path


def export_data(db_path: Path, out_dir: Path, carpool_name: str | None, all_carpools: bool) -> None:
    if not db_path.exists():
        raise FileNotFoundError(f"Database not found: {db_path}")

    out_dir.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(str(db_path))
    con.row_factory = sqlite3.Row
    cur = con.cursor()

    if all_carpools:
        carpools = cur.execute(
            "SELECT id, name, active FROM carpools ORDER BY id"
        ).fetchall()
    else:
        carpools = cur.execute(
            "SELECT id, name, active FROM carpools WHERE LOWER(name) = LOWER(?)",
            (carpool_name,),
        ).fetchall()

    if not carpools:
        raise ValueError(f"No matching carpool found for: {carpool_name}")

    # Assign clean sequential IDs (1, 2, ...) for the Google Sheet
    carpool_id_map: dict[int, int] = {}
    sheet_carpools = []
    for idx, cp in enumerate(carpools, start=1):
        carpool_id_map[cp["id"]] = idx
        sheet_carpools.append({
            "id": idx,
            "name": cp["name"],
            "active": cp["active"],
        })

    old_cids = tuple(carpool_id_map.keys())
    placeholders = ",".join("?" for _ in old_cids)

    memberships = cur.execute(
        f"""
        SELECT cm.carpool_id, cm.user_id, cm.member_key, cm.display_name, cm.active, u.username
        FROM carpool_memberships cm
        JOIN users u ON u.id = cm.user_id
        WHERE cm.carpool_id IN ({placeholders})
        ORDER BY cm.display_name, cm.user_id
        """,
        old_cids,
    ).fetchall()

    # Build deduplicated members list sorted by display_name
    user_info: dict[int, dict] = {}
    for m in memberships:
        uid = m["user_id"]
        if uid not in user_info:
            user_info[uid] = {
                "username": m["username"],
                "display_name": m["display_name"],
                "member_key": m["member_key"],
                "active": 1,
            }

    sorted_uids = sorted(user_info.keys(), key=lambda u: user_info[u]["display_name"].lower())
    user_id_map: dict[int, int] = {}
    sheet_members = []
    for idx, uid in enumerate(sorted_uids, start=1):
        user_id_map[uid] = idx
        info = user_info[uid]
        sheet_members.append({
            "id": idx,
            "email": f"REPLACE_{info['username'].upper()}_EMAIL@gmail.com",
            "display_name": info["display_name"],
            "member_key": info["member_key"],
            "active": info["active"],
        })

    sheet_memberships = []
    for m in memberships:
        sheet_memberships.append({
            "carpool_id": carpool_id_map[m["carpool_id"]],
            "member_id": user_id_map[m["user_id"]],
            "display_name": m["display_name"],
            "member_key": m["member_key"],
            "active": m["active"],
        })

    entries = cur.execute(
        f"""
        SELECT day, carpool_id, user_id, role, update_user, update_ts
        FROM entries
        WHERE carpool_id IN ({placeholders})
        ORDER BY day ASC, carpool_id ASC, user_id ASC
        """,
        old_cids,
    ).fetchall()

    sheet_entries = []
    skipped = 0
    for e in entries:
        cid_new = carpool_id_map.get(e["carpool_id"])
        mid_new = user_id_map.get(e["user_id"])
        if cid_new is None or mid_new is None:
            skipped += 1
            continue
        day_clean = str(e["day"] or "").strip()[:10]
        sheet_entries.append({
            "day": day_clean,
            "carpool_id": cid_new,
            "member_id": mid_new,
            "role": str(e["role"] or "").strip().upper(),
            "update_user": str(e["update_user"] or "").strip(),
            "update_ts": str(e["update_ts"] or "").strip(),
        })

    def write_csv(filename: str, fieldnames: list[str], rows: list[dict]) -> None:
        path = out_dir / filename
        with path.open("w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=fieldnames)
            writer.writeheader()
            writer.writerows(rows)
        print(f"Wrote {len(rows):4d} rows -> {path}")

    write_csv("carpools.csv", ["id", "name", "active"], sheet_carpools)
    write_csv("members.csv", ["id", "email", "display_name", "member_key", "active"], sheet_members)
    write_csv(
        "carpool_memberships.csv",
        ["carpool_id", "member_id", "display_name", "member_key", "active"],
        sheet_memberships,
    )
    write_csv(
        "np_data.csv",
        ["day", "carpool_id", "member_id", "role", "update_user", "update_ts"],
        sheet_entries,
    )
    if skipped:
        print(f"Note: skipped {skipped} orphaned entry rows.")


def main() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description="Export NerdPool SQLite data to Google Sheets CSVs")
    parser.add_argument("--db", default=str(repo_root / "np_data.db"), help="Path to np_data.db")
    parser.add_argument("--out", default=str(repo_root / "export"), help="Output directory for CSV files")
    parser.add_argument("--carpool", default="Carpool Diem", help="Carpool name to export (default: Carpool Diem)")
    parser.add_argument("--all-carpools", action="store_true", help="Export all carpools instead of just one")
    args = parser.parse_args()

    export_data(Path(args.db), Path(args.out), args.carpool, args.all_carpools)


if __name__ == "__main__":
    main()
