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

package httputils

import (
	"errors"
	"testing"
)

func TestValidateSlackWebhookURL(t *testing.T) {
	testCases := []struct {
		name          string
		url           string
		expectedError error
	}{
		//nolint:gosec // WONTFIX: testing a webhook URL format, not a real webhook
		{
			name:          "Valid URL",
			url:           "https://hooks.slack.com/services/T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX",
			expectedError: nil,
		},
		{
			name:          "Invalid Scheme (http)",
			url:           "http://hooks.slack.com/services/T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX",
			expectedError: ErrInvalidSlackWebhookURL,
		},
		{
			name:          "Invalid Host",
			url:           "https://slack.hooks.com/services/T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX",
			expectedError: ErrInvalidSlackWebhookURL,
		},
		{
			name:          "Invalid Path (missing /services/)",
			url:           "https://hooks.slack.com/foo/bar",
			expectedError: ErrInvalidSlackWebhookURL,
		},
		//nolint:gosec // WONTFIX: testing userinfo rejection, not real credentials
		{
			name:          "Invalid Userinfo",
			url:           "https://user:pass@hooks.slack.com/services/T00000000/B00000000/XXXX",
			expectedError: ErrInvalidSlackWebhookURL,
		},
		{
			name:          "Invalid URL format",
			url:           "://foo-bar",
			expectedError: ErrInvalidSlackWebhookURL,
		},
	}

	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateSlackWebhookURL(tc.url)

			if tc.name == "Invalid URL format" {
				if err == nil {
					t.Error("Expected error for invalid URL format, got nil")
				}

				return
			}

			if !errors.Is(err, tc.expectedError) {
				t.Errorf("Expected error %v, got %v", tc.expectedError, err)
			}
		})
	}
}
