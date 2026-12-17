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

output "ingestion_topic_id" {
  value = google_pubsub_topic.main["ingestion_jobs"].id
}

output "ingestion_subscription_id" {
  value = google_pubsub_subscription.main_sub["ingestion_jobs"].id
}

output "batch_updates_topic_id" {
  value = google_pubsub_topic.main["batch_updates"].id
}

output "batch_updates_subscription_id" {
  value = google_pubsub_subscription.main_sub["batch_updates"].id
}

output "notification_topic_id" {
  value = google_pubsub_topic.main["notification_events"].id
}

output "notification_subscription_id" {
  value = google_pubsub_subscription.main_sub["notification_events"].id
}

output "email_delivery_topic_id" {
  value = google_pubsub_topic.main["chime_delivery"].id
}

output "email_delivery_subscription_id" {
  value = google_pubsub_subscription.main_sub["chime_delivery"].id
}

output "webhook_delivery_topic_id" {
  value = google_pubsub_topic.main["webhook_delivery"].id
}

output "webhook_delivery_subscription_id" {
  value = google_pubsub_subscription.main_sub["webhook_delivery"].id
}

output "vcs_scan_tasks_topic_id" {
  value = google_pubsub_topic.main["vcs_scan_tasks"].id
}

output "vcs_scan_tasks_topic_name" {
  value = google_pubsub_topic.main["vcs_scan_tasks"].name
}

output "vcs_scan_tasks_subscription_id" {
  value = google_pubsub_subscription.main_sub["vcs_scan_tasks"].id
}

output "github_issue_delivery_topic_id" {
  value = google_pubsub_topic.main["github_issue_delivery"].id
}

output "github_issue_delivery_topic_name" {
  value = google_pubsub_topic.main["github_issue_delivery"].name
}

output "github_issue_delivery_subscription_id" {
  value = google_pubsub_subscription.main_sub["github_issue_delivery"].id
}
