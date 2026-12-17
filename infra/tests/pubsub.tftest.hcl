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

mock_provider "google" {}

mock_provider "google" {
  alias = "internal_project"
}

run "pubsub_invariants" {
  command = plan

  module {
    source = "./pubsub"
  }

  providers = {
    google                  = google
    google.internal_project = google.internal_project
  }

  override_data {
    target = data.google_project.pubsub_project
    values = {
      number = "123456789012"
    }
  }

  variables {
    project_id               = "test-internal-project"
    env_id                   = "test"
    notification_channel_ids = ["projects/test-host/notificationChannels/1"]
  }

  assert {
    condition = alltrue([
      for s in concat(
        values(google_pubsub_subscription.dlq_sub),
        values(google_pubsub_subscription.main_sub),
      ) : length(s.expiration_policy) == 1 && s.expiration_policy[0].ttl == ""
    ])
    error_message = "Every Pub/Sub subscription must set expiration_policy { ttl = \"\" } to disable 31-day inactivity expiry."
  }

  assert {
    condition = alltrue([
      for k, topic in google_pubsub_topic.dlq : (
        contains(keys(google_pubsub_subscription.dlq_sub), k) &&
        google_pubsub_subscription.dlq_sub[k].topic == topic.name &&
        contains(keys(google_pubsub_topic_iam_member.dead_letter_publisher), k) &&
        google_pubsub_topic_iam_member.dead_letter_publisher[k].topic == topic.name &&
        google_pubsub_topic_iam_member.dead_letter_publisher[k].role == "roles/pubsub.publisher" &&
        google_pubsub_topic_iam_member.dead_letter_publisher[k].member == "serviceAccount:service-123456789012@gcp-sa-pubsub.iam.gserviceaccount.com"
      )
    ])
    error_message = "Every DLQ topic must have a DLQ subscription and roles/pubsub.publisher granted to the Pub/Sub service agent."
  }

  assert {
    condition = alltrue([
      for k, sub in google_pubsub_subscription.main_sub : (
        length(sub.dead_letter_policy) == 1 &&
        sub.dead_letter_policy[0].max_delivery_attempts >= 5 &&
        contains(keys(google_pubsub_subscription_iam_member.dead_letter_subscriber), k) &&
        google_pubsub_subscription_iam_member.dead_letter_subscriber[k].subscription == sub.name &&
        google_pubsub_subscription_iam_member.dead_letter_subscriber[k].role == "roles/pubsub.subscriber" &&
        google_pubsub_subscription_iam_member.dead_letter_subscriber[k].member == "serviceAccount:service-123456789012@gcp-sa-pubsub.iam.gserviceaccount.com"
      )
    ])
    error_message = "Every consumer subscription must configure dead_letter_policy and grant roles/pubsub.subscriber to the Pub/Sub service agent."
  }

  assert {
    condition = alltrue(flatten([
      for policy in [
        google_monitoring_alert_policy.dlq_non_empty,
        google_monitoring_alert_policy.queue_latency,
        google_monitoring_alert_policy.dlq_forwarding_failure,
        ] : [
        for cond in policy.conditions : [
          for agg in cond.condition_threshold[0].aggregations : (
            tonumber(trimsuffix(cond.condition_threshold[0].duration, "s")) == 0 ||
            agg.per_series_aligner != "ALIGN_MAX" ||
            tonumber(trimsuffix(agg.alignment_period, "s")) <= tonumber(trimsuffix(cond.condition_threshold[0].duration, "s"))
          )
        ]
      ]
    ]))
    error_message = "Monitoring alert policies must not pair ALIGN_MAX with alignment_period > duration when duration > 0."
  }

  assert {
    condition = (
      strcontains(google_monitoring_alert_policy.dlq_forwarding_failure.conditions[0].condition_threshold[0].filter, "metric.label.response_code != \"success\"") &&
      strcontains(google_monitoring_alert_policy.dlq_forwarding_failure.conditions[0].condition_threshold[0].filter, "metric.label.response_code != \"unavailable\"") &&
      strcontains(google_monitoring_alert_policy.dlq_forwarding_failure.conditions[0].condition_threshold[0].filter, "metric.label.response_code != \"deadline_exceeded\"") &&
      alltrue([
        for sub in values(google_pubsub_subscription.main_sub) :
        strcontains(google_monitoring_alert_policy.dlq_forwarding_failure.conditions[0].condition_threshold[0].filter, "\"${sub.name}\"")
      ])
    )
    error_message = "dlq_forwarding_failure must filter out success/unavailable/deadline_exceeded and cover all consumer subscriptions."
  }
}
