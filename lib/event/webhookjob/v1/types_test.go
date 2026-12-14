// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package v1

import (
	"bytes"
	"log/slog"
	"strings"
	"testing"
)

func TestWebhookJobEvent_LogValueRedactsURL(t *testing.T) {
	//nolint:gosec // Synthetic test URL for redaction assertion.
	const secretURL = "https://hooks.slack.com/services/T0/B0/SYNTHETIC_SECRET"
	//nolint:exhaustruct // Only fields relevant to structured logging are needed.
	evt := WebhookJobEvent{
		SubscriptionID: "sub-1",
		ChannelID:      "chan-1",
		WebhookType:    WebhookTypeSlack,
		WebhookURL:     secretURL,
		Metadata:       WebhookJobEventMetadata{EventID: "evt-1"},
	}

	for _, tc := range []struct {
		name string
		val  slog.LogValuer
	}{
		{"value", evt},
		{"pointer", &evt},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, format := range []string{"text", "json"} {
				var buf bytes.Buffer
				var handler slog.Handler = slog.NewTextHandler(&buf, nil)
				if format == "json" {
					handler = slog.NewJSONHandler(&buf, nil)
				}
				slog.New(handler).Info("evt", "event", tc.val)
				out := buf.String()
				if strings.Contains(out, secretURL) {
					t.Errorf("%s log leaked webhook URL: %s", format, out)
				}
				if !strings.Contains(out, "[REDACTED]") || !strings.Contains(out, "chan-1") {
					t.Errorf("%s log missing redaction or channel_id: %s", format, out)
				}
			}
		})
	}
}
