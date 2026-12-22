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

package gh

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/google/go-github/v79/github"
)

var (
	// ErrSecondaryRateLimit is returned when GitHub signals a secondary rate limit (403 or 429).
	ErrSecondaryRateLimit = errors.New("github secondary rate limit exceeded")
	// ErrNilIssueRequest indicates a nil IssueRequest was provided.
	ErrNilIssueRequest = errors.New("nil issue request provided")
)

func isIssueCreateRateLimit(resp *github.Response, err error) bool {
	if IsRateLimitError(err) {
		return true
	}
	if resp == nil || resp.Response == nil {
		return false
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		return true
	}
	if resp.StatusCode != http.StatusForbidden {
		return false
	}
	if resp.Header.Get(headerRateLimitRemaining) == "0" || resp.Header.Get(headerRetryAfter) != "" {
		return true
	}

	return strings.Contains(strings.ToLower(err.Error()), "rate limit")
}

// CreateIssue creates a new issue in the target repository.
func (c *Client) CreateIssue(
	ctx context.Context,
	owner, repo string,
	req *github.IssueRequest,
) (*github.Issue, error) {
	if req == nil {
		return nil, ErrNilIssueRequest
	}

	issue, resp, err := c.issuesClient.Create(ctx, owner, repo, req)
	if err != nil {
		if isIssueCreateRateLimit(resp, err) {
			return nil, errors.Join(err, ErrSecondaryRateLimit)
		}

		return nil, fmt.Errorf("failed to create issue in %s/%s: %w", owner, repo, err)
	}

	return issue, nil
}
