"""Run from the repo root: python scripts/workout_sync.py YYYY-MM-DD [confirmed.json].
Uses VitalSync's client access rules. No file means read only.
"""
import datetime
import hashlib
import json
import re
import sys
import urllib.request
from pathlib import Path

config = Path("lib/firebaseConfig.ts").read_text()
user = re.search(r'PERSONAL_USER_ID = "(.*?)"', config)[1]
project = re.search(r'projectId: "(.*?)"', config)[1]
root = f"https://firestore.googleapis.com/v1/projects/{project}/databases/(default)/documents"


def request(path, body):
    req = urllib.request.Request(root + path, data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.load(response)


def encode(value):
    if value is None:
        return {"nullValue": None}
    if isinstance(value, bool):
        return {"booleanValue": value}
    if isinstance(value, int):
        return {"integerValue": str(value)}
    if isinstance(value, float):
        return {"doubleValue": value}
    if isinstance(value, list):
        return {"arrayValue": {"values": [encode(item) for item in value]}}
    if isinstance(value, dict):
        return {"mapValue": {"fields": {k: encode(v) for k, v in value.items()}}}
    return {"stringValue": value}


def sessions(day):
    filters = [{"fieldFilter": {"field": {"fieldPath": key}, "op": "EQUAL",
                                "value": encode(value)}}
               for key, value in [("userId", user), ("date", day)]]
    query = {"from": [{"collectionId": "workouts"}],
             "where": {"compositeFilter": {"op": "AND", "filters": filters}}}
    rows = request(":runQuery", {"structuredQuery": query})
    return [row["document"] for row in rows if "document" in row]


def main():
    day = datetime.date.fromisoformat(sys.argv[1]).isoformat()
    existing = sessions(day)
    if len(sys.argv) == 2:
        print(json.dumps(existing, ensure_ascii=False))
        return
    data = json.loads(Path(sys.argv[2]).read_text())
    if data.get("confirmedByUser") is not True or data.get("date") != day:
        sys.exit("Check date and confirmation")
    if not (data.get("exercises") or data.get("cardioExercises")):
        sys.exit("Empty workout")
    for exercise in data.get("exercises", []):
        if not exercise.get("sets"):
            sys.exit("Missing sets")
        for item in exercise["sets"]:
            item.setdefault("reps", 15)
    key = data["idempotencyKey"].strip()
    if not key:
        sys.exit("Missing session key")
    identifier = f"gpt-{day}-" + hashlib.sha256(key.encode()).hexdigest()[:16]
    fields = encode(dict(data, userId=user))["mapValue"]["fields"]
    if not existing:
        name = root.split("/v1/")[1] + "/workouts/" + identifier
        write = {"update": {"name": name, "fields": fields},
                 "currentDocument": {"exists": False},
                 "updateTransforms": [{"fieldPath": "createdAt", "setToServerValue": "REQUEST_TIME"}]}
        request(":commit", {"writes": [write]})
        existing = sessions(day)
    for record in existing:
        if record["name"].endswith("/" + identifier) and all(
                record["fields"].get(k) == v for k, v in fields.items()):
            print("Verified", identifier)
            return
    sys.exit("Check existing day or write result before retrying")


if __name__ == "__main__":
    main()
