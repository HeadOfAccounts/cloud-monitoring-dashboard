# Alerts and Testing

**Project:** Cloud-Based System Resource Monitoring Dashboard
**Date:** November 30, 2026

## 1. Objective

The purpose of this section was to test the resource monitoring system and implement automatic Slack notifications when CPU, memory, or disk usage exceeds a set threshold.

## 2. Default Thresholds

| Resource | Threshold |
|--------  |---------  |
| CPU      | 80%       |
| Memory   | 85%       |
| Disk     | 90%       |

## 3. Slack Integration

Slack notifications were implemented using an incoming webhook. The webhook URL is securely stored as a GitHub Codespaces secret called `SLACK_WEBHOOK_URL`.

The system automatically sends a message to the `#server-alerts` channel when a resource exceeds its threshold. Each notification includes the server name, resource type, current usage, and threshold.

## 4. Simulated Testing

Simulated resource readings were sent to the Flask API using curl.

| Test         | Usage            | Threshold | Result |
|--------------|------------------|-----------|--------|
| CPU          | 96%              | 80%       | Passed |
| Memory       | 95%              | 85%       | Passed |
| Disk         | 95%              | 90%       | Passed |
| Normal usage | Below thresholds | Default   | Passed |

All three resource alerts were successfully delivered to Slack. Normal resource usage did not trigger an alert.

## 5. Actual Resource Testing

Actual resource testing was performed using stress-ng, temporary disk files, and the Python collector.

| Resource | Highest Observed Usage | Test Threshold | Result |
|----------|-----------------------:|---------------:|--------|
| CPU      | 100%                   | 80%            | Passed |
| Memory   | 61.8%                  | 55%            | Passed |
| Disk     | 41.2%                  | 39%            | Passed |

### CPU Testing

Both CPU cores were stressed for approximately 30 seconds. CPU usage reached 100%, and Slack successfully received notifications.

### Memory Testing

A 1 GB memory workload was used for approximately 30 seconds. The memory threshold was temporarily lowered to 55% to prevent excessive memory usage.

### Disk Testing

A temporary 1 GB file was created on the root filesystem. Disk usage increased from 37.9% to 41.2%, exceeding the temporary threshold of 39%.

The temporary file was removed, and all original thresholds were restored after testing.

## 6. Issues and Solutions

| Issue                                                        | Solution                                     |
|--------------------------------------------------------------|----------------------------------------------|
| Automatic Slack notifications initially failed               | Restarted the older Flask server             |
| Port 5000 was already in use                                 | Stopped the existing Flask process           |
| Temporary file in /tmp did not increase monitored disk usage | Created the test file on the root filesystem |

## 7. Future Improvements

The current system sends repeated notifications when resource usage remains above a threshold. A notification cooldown could be added in the future to prevent too many messages from being sent.

## 8. Conclusion

All simulated and actual resource alert tests were completed successfully. The system detected high resource usage and automatically notified the Slack channel. The testing confirmed that the collector, Flask API, database, and Slack notification system work together in the Codespaces testing environment.