import os
import json
import urllib.request


def send_slack_alert(vm_id, metric, value, threshold):
    webhook_url = os.getenv("SLACK_WEBHOOK_URL")

    if not webhook_url:
        return False

    message = (
        f":rotating_light: *High {metric.upper()} Usage Detected*\n"
        f"*Server:* {vm_id}\n"
        f"*Resource:* {metric.upper()}\n"
        f"*Current Usage:* {value:.1f}%\n"
        f"*Threshold:* {threshold:.1f}%\n"
        f"*Status:* Threshold exceeded"
    )

    data = json.dumps({"text": message}).encode("utf-8")

    try:
        req = urllib.request.Request(
            webhook_url,
            data=data,
            headers={"Content-Type": "application/json"},
            method="POST"
        )

        with urllib.request.urlopen(req, timeout=5) as response:
            return response.status == 200

    except Exception:
        print("Slack notification failed.")
        return False