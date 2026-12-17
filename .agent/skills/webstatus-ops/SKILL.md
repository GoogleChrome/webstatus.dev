---
name: webstatus-ops
description: Production operational triage runbook and verification checklist for webstatus.dev Pub/Sub workers, dead-letter queues, and Cloud Run services.
---

# webstatus-ops

This skill provides a structured, evidence-first triage checklist for investigating `webstatus.dev` Pub/Sub latency, dead-letter queue, and worker alerts. Replace `<PROJECT_ID>`, `<PROJECT_NUMBER>`, and `<ENV_ID>` (`staging` or `prod`) with the target environment's values.

## 1. Evidence-First Triage Checklist

Follow these steps in order before proposing infrastructure or alert-threshold changes:

1. **Compare Against a Known-Good Day**: Pull the same worker log counts and Pub/Sub latency metrics for a quiet 24-hour baseline window so you know what normal volume, scan latency, and error rates look like.
2. **Account for 100% of Message Outcomes**: Group worker logs by error class (`ack`, `nack`, `ack_permanent`, HTTP status code, timeout type) and verify the sum matches the total deliveries in the window. Never assume a single noisy log line explains the entire alert.
3. **Compare `delivery_attempt` Against `max_delivery_attempts`**: Inspect `delivery_attempt` in worker logs (`lib/gcppubsub`). If messages are being delivered more times than `max_delivery_attempts` (default `5`), dead-letter forwarding is failing.
4. **Audit Dead-Letter Health Directly**:
   - Confirm the dead-letter subscription exists (`gcloud pubsub subscriptions describe`) and has `expirationPolicy: {}` (`ttl = ""`). Without `expiration_policy { ttl = "" }`, Cloud Pub/Sub deletes idle DLQ subscriptions after 31 days.
   - Verify IAM on both sides of the dead-letter hop:
     - Source subscription grants `roles/pubsub.subscriber` to `serviceAccount:service-<PROJECT_NUMBER>@gcp-sa-pubsub.iam.gserviceaccount.com`.
     - Dead-letter topic grants `roles/pubsub.publisher` to `serviceAccount:service-<PROJECT_NUMBER>@gcp-sa-pubsub.iam.gserviceaccount.com`.
   - Query `pubsub.googleapis.com/subscription/dead_letter_message_count` grouped by `metric.label.response_code`. The success value is **`"success"`** (not `"ok"`). Any `permission_denied` or `not_found` count confirms broken dead-letter forwarding.
5. **Measure Backoff Before Changing Alert Thresholds**: Compute actual inter-attempt intervals for individual `msg_id` values from logs before proposing changes to `queue_latency` (`oldest_unacked_message_age`) thresholds or `retry_policy` bounds. Never pair `ALIGN_MAX` with `alignment_period > duration` on a threshold alert — it masks recovery and delays detection.
6. **Separate Upstream Rate Limits From Timeouts (`vcs_scanner`)**:
   - Check `http_status`, `header_wait_ms`, `retry_after`, `ratelimit_remaining`, and `github_request_id` on archive download failures.
   - Distinguish HTTP `429` / secondary rate limits (`Retry-After` present) from response-header timeouts (`awaiting response headers`) and archive stream timeouts (`context deadline exceeded`). Raising header timeouts during a `429` or cold-archive storm can worsen concurrency pressure.

## 2. Diagnostic Command Recipes

### Inspect Subscription Configuration & Expiry

```bash
gcloud pubsub subscriptions describe vcs-scan-tasks-sub-<ENV_ID> \
  --project=<PROJECT_ID> \
  --format='yaml(name,deadLetterPolicy,retryPolicy,expirationPolicy,messageRetentionDuration)'

gcloud pubsub subscriptions describe code-subscriptions-dead-letter-sub-<ENV_ID> \
  --project=<PROJECT_ID> \
  --format='yaml(name,expirationPolicy,messageRetentionDuration)'
```

### Verify Pub/Sub Service Agent Dead-Letter IAM

```bash
gcloud pubsub subscriptions get-iam-policy vcs-scan-tasks-sub-<ENV_ID> \
  --project=<PROJECT_ID>

gcloud pubsub topics get-iam-policy code-subscriptions-dead-letter-<ENV_ID> \
  --project=<PROJECT_ID>
```

### Check Dead-Letter Forwarding Metric (`response_code`)

Query Cloud Monitoring for `metric.type="pubsub.googleapis.com/subscription/dead_letter_message_count"` in `<PROJECT_ID>`, grouped by `resource.label.subscription_id` and `metric.label.response_code`:

- `response_code="success"`: message forwarded to the dead-letter topic.
- `response_code="permission_denied"`: missing Pub/Sub service-agent IAM on the source subscription or dead-letter topic.
- `response_code="not_found"`: dead-letter topic does not exist.
- `response_code="unavailable"` / `"deadline_exceeded"`: transient Pub/Sub forwarding RPC error (retried on next delivery).

### Query Worker Per-Message Delivery Logs

```bash
gcloud logging read \
  'resource.type="cloud_run_worker_pool" AND resource.labels.worker_pool_name:"vcs-scanner-<ENV_ID>" AND jsonPayload.msg_id:*' \
  --project=<PROJECT_ID> \
  --freshness=1h \
  --limit=50 \
  --format='table(timestamp,severity,jsonPayload.msg_id,jsonPayload.delivery_attempt,jsonPayload.msg_age_ms,jsonPayload.duration_ms,jsonPayload.ack_action,jsonPayload.message)'
```

## 3. Pre-Apply & Post-Triage Checklist for DLQ Changes

1. **Before Applying DLQ IAM Fixes**: Confirm there is no active backlog of persistently failing messages that will immediately flood the dead-letter topic and fire `Pub/Sub DLQ Non-Empty`. Apply Terraform to `staging` first, verify zero `permission_denied` counts, then apply to `prod`.
2. **Clearing Triaged DLQ Messages**: Because DLQ subscriptions have no automated pull consumer, messages stay unacknowledged for up to `message_retention_duration` (7 days by default), keeping `Pub/Sub DLQ Non-Empty` active. After inspecting and triaging messages in a DLQ subscription, clear the backlog by seeking the DLQ subscription to the current timestamp:

```bash
gcloud pubsub subscriptions seek code-subscriptions-dead-letter-sub-<ENV_ID> \
  --project=<PROJECT_ID> \
  --time="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
```
