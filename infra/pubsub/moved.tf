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

# State migrations from individual Pub/Sub topic/subscription blocks into the for_each maps in
# main.tf. Keep these blocks until both staging and prod have applied cleanly.

# --- Dead-letter topics & subscriptions ---

moved {
  from = google_pubsub_topic.ingestion_dlq
  to   = google_pubsub_topic.dlq["ingestion"]
}

moved {
  from = google_pubsub_subscription.ingestion_dlq_sub
  to   = google_pubsub_subscription.dlq_sub["ingestion"]
}

moved {
  from = google_pubsub_topic.notification_dlq
  to   = google_pubsub_topic.dlq["notification"]
}

moved {
  from = google_pubsub_subscription.notification_dlq_sub
  to   = google_pubsub_subscription.dlq_sub["notification"]
}

moved {
  from = google_pubsub_topic.delivery_dlq
  to   = google_pubsub_topic.dlq["delivery"]
}

moved {
  from = google_pubsub_subscription.delivery_dlq_sub
  to   = google_pubsub_subscription.dlq_sub["delivery"]
}

moved {
  from = google_pubsub_topic.code_subscriptions_dlq
  to   = google_pubsub_topic.dlq["code_subscriptions"]
}

moved {
  from = google_pubsub_subscription.code_subscriptions_dlq_sub
  to   = google_pubsub_subscription.dlq_sub["code_subscriptions"]
}

# --- Main topics & consumer subscriptions ---

moved {
  from = google_pubsub_topic.batch_updates
  to   = google_pubsub_topic.main["batch_updates"]
}

moved {
  from = google_pubsub_subscription.batch_updates_sub
  to   = google_pubsub_subscription.main_sub["batch_updates"]
}

moved {
  from = google_pubsub_topic.ingestion_jobs
  to   = google_pubsub_topic.main["ingestion_jobs"]
}

moved {
  from = google_pubsub_subscription.ingestion_jobs_sub
  to   = google_pubsub_subscription.main_sub["ingestion_jobs"]
}

moved {
  from = google_pubsub_topic.notification_events
  to   = google_pubsub_topic.main["notification_events"]
}

moved {
  from = google_pubsub_subscription.notification_events_sub
  to   = google_pubsub_subscription.main_sub["notification_events"]
}

moved {
  from = google_pubsub_topic.chime_delivery
  to   = google_pubsub_topic.main["chime_delivery"]
}

moved {
  from = google_pubsub_subscription.chime_delivery_sub
  to   = google_pubsub_subscription.main_sub["chime_delivery"]
}

moved {
  from = google_pubsub_topic.webhook_delivery
  to   = google_pubsub_topic.main["webhook_delivery"]
}

moved {
  from = google_pubsub_subscription.webhook_delivery_sub
  to   = google_pubsub_subscription.main_sub["webhook_delivery"]
}

moved {
  from = google_pubsub_topic.vcs_scan_tasks
  to   = google_pubsub_topic.main["vcs_scan_tasks"]
}

moved {
  from = google_pubsub_subscription.vcs_scan_tasks_sub
  to   = google_pubsub_subscription.main_sub["vcs_scan_tasks"]
}

moved {
  from = google_pubsub_topic.github_issue_delivery
  to   = google_pubsub_topic.main["github_issue_delivery"]
}

moved {
  from = google_pubsub_subscription.github_issue_delivery_sub
  to   = google_pubsub_subscription.main_sub["github_issue_delivery"]
}
