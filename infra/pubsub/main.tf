# Copyright 2026 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

# Pub/Sub topics, subscriptions, dead-letter queues, and forwarding IAM are driven from two
# declarative maps (local.dead_letter_queues and local.pipelines) so every pipeline enforces
# these invariants by construction:
#
# 1. Every subscription explicitly disables Pub/Sub's default 31-day inactivity expiration
#    (expiration_policy { ttl = "" }). Without this, DLQ subscriptions (which have no active
#    pull consumer) and temporarily idle subscriptions are silently deleted by GCP after 31 days.
# 2. Every DLQ topic has a matching DLQ subscription created before the Pub/Sub service agent
#    is granted roles/pubsub.publisher, so forwarded messages are never dropped into a
#    subscriptionless topic.
# 3. Every consumer subscription has a retry_policy (10s..300s exponential backoff), a
#    dead_letter_policy (max_delivery_attempts = 5), and a matching roles/pubsub.subscriber grant
#    for the Pub/Sub service agent. Without both IAM grants, max_delivery_attempts is not enforced
#    (dead_letter_message_count records response_code="permission_denied") and failing messages
#    retry until message_retention_duration expires.
#
# The maximum backoff (300s) is kept well below the queue_latency alert's 600s threshold so that,
# once a dependency recovers, waiting messages are retried within 5 minutes and a short outage
# that has already ended does not keep oldest_unacked_message_age above the threshold.

data "google_project" "pubsub_project" {
  provider   = google.internal_project
  project_id = var.project_id
}

locals {
  subscription_retry_minimum_backoff = "10s"
  subscription_retry_maximum_backoff = "300s"
  dead_letter_max_delivery_attempts  = 5

  pubsub_service_agent = "serviceAccount:service-${data.google_project.pubsub_project.number}@gcp-sa-pubsub.iam.gserviceaccount.com"

  # Dead-letter queue groups. Each entry creates a DLQ topic, a never-expiring DLQ subscription,
  # and a roles/pubsub.publisher grant for the Pub/Sub service agent.
  dead_letter_queues = {
    ingestion = {
      name_prefix = "ingestion-jobs-dead-letter"
    }
    notification = {
      name_prefix = "notification-events-dead-letter"
    }
    delivery = {
      name_prefix = "delivery-dead-letter"
    }
    code_subscriptions = {
      name_prefix = "code-subscriptions-dead-letter"
    }
  }

  # Consumer pipelines. Each entry creates a main topic, a consumer subscription with
  # expiration_policy { ttl = "" }, dead_letter_policy, retry_policy, and a roles/pubsub.subscriber
  # grant for the Pub/Sub service agent.
  pipelines = {
    # 1. Ingestion Pipeline (Search Refresh)
    batch_updates = {
      name_prefix                = "batch-updates"
      dlq                        = "ingestion"
      message_retention_duration = null
      alert_latency              = false
    }
    ingestion_jobs = {
      name_prefix                = "ingestion-jobs"
      dlq                        = "ingestion"
      message_retention_duration = null
      alert_latency              = true
    }

    # 2. Notification Pipeline (Event Processing)
    notification_events = {
      name_prefix                = "notification-events"
      dlq                        = "notification"
      message_retention_duration = null
      alert_latency              = true
    }

    # 3. Delivery Pipeline (Email & Webhook Sending)
    chime_delivery = {
      name_prefix                = "chime-delivery"
      dlq                        = "delivery"
      message_retention_duration = null
      alert_latency              = true
    }
    webhook_delivery = {
      name_prefix                = "webhook-delivery"
      dlq                        = "delivery"
      message_retention_duration = null
      alert_latency              = false
    }

    # 4. Code Subscriptions Pipeline
    vcs_scan_tasks = {
      name_prefix = "vcs-scan-tasks"
      dlq         = "code_subscriptions"
      # Scan tasks are idempotent "rescan this repository" triggers, and vcs-sync re-publishes
      # every repository on each run (vcs_sync_region_schedules), so older copies are redundant.
      # Keep retention short so a task that can never succeed cannot pile up thousands of copies
      # (the default is 7 days). Keep this longer than the vcs-sync interval.
      message_retention_duration = "3600s"
      alert_latency              = true
    }
    github_issue_delivery = {
      name_prefix                = "github-issue-delivery"
      dlq                        = "code_subscriptions"
      message_retention_duration = null
      alert_latency              = true
    }
  }
}

# ==========================================
# Dead-Letter Topics & Subscriptions
# ==========================================

resource "google_pubsub_topic" "dlq" {
  for_each = local.dead_letter_queues
  name     = "${each.value.name_prefix}-${var.env_id}"
  project  = var.project_id
}

resource "google_pubsub_subscription" "dlq_sub" {
  for_each = local.dead_letter_queues
  name     = "${each.value.name_prefix}-sub-${var.env_id}"
  topic    = google_pubsub_topic.dlq[each.key].name
  project  = var.project_id

  expiration_policy {
    ttl = ""
  }
}

# ==========================================
# Main Topics & Consumer Subscriptions
# ==========================================

resource "google_pubsub_topic" "main" {
  for_each = local.pipelines
  name     = "${each.value.name_prefix}-${var.env_id}"
  project  = var.project_id
}

resource "google_pubsub_subscription" "main_sub" {
  for_each = local.pipelines
  name     = "${each.value.name_prefix}-sub-${var.env_id}"
  topic    = google_pubsub_topic.main[each.key].name
  project  = var.project_id

  message_retention_duration = each.value.message_retention_duration

  expiration_policy {
    ttl = ""
  }

  dead_letter_policy {
    dead_letter_topic     = google_pubsub_topic.dlq[each.value.dlq].id
    max_delivery_attempts = local.dead_letter_max_delivery_attempts
  }

  retry_policy {
    minimum_backoff = local.subscription_retry_minimum_backoff
    maximum_backoff = local.subscription_retry_maximum_backoff
  }
}

# ==========================================
# Dead-Letter Forwarding Permissions
# ==========================================

resource "google_pubsub_topic_iam_member" "dead_letter_publisher" {
  for_each = local.dead_letter_queues
  provider = google.internal_project
  project  = var.project_id
  topic    = google_pubsub_topic.dlq[each.key].name
  role     = "roles/pubsub.publisher"
  member   = local.pubsub_service_agent

  # Create the dead-letter subscriptions first so that no forwarded message is published to a
  # topic without a subscription (such messages are silently dropped).
  depends_on = [google_pubsub_subscription.dlq_sub]
}

resource "google_pubsub_subscription_iam_member" "dead_letter_subscriber" {
  for_each     = local.pipelines
  provider     = google.internal_project
  project      = var.project_id
  subscription = google_pubsub_subscription.main_sub[each.key].name
  role         = "roles/pubsub.subscriber"
  member       = local.pubsub_service_agent
}
