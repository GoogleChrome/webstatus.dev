// Copyright 2023 Google LLC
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
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/google/go-github/v79/github"
)

type ClientOption func(*github.Client)

// maxArchiveLinkRedirects is the number of 301 Moved Permanently responses followed when
// requesting a repository archive link. GitHub returns a 301 for the old name of a renamed
// or transferred repository, which can happen for scan tasks queued before the rename.
const maxArchiveLinkRedirects = 3

// Connection setup limits for archive downloads. They do not limit how long the archive body
// takes to stream.
const (
	archiveDialTimeout           = 5 * time.Second
	archiveTLSHandshakeTimeout   = 5 * time.Second
	archiveResponseHeaderTimeout = 15 * time.Second
	archiveTCPKeepAlive          = 30 * time.Second
)

// ErrRedirectNotFollowed is returned when GitHub responds with a redirect that was not followed:
// the 301 limit (maxArchiveLinkRedirects) was exhausted, a redirect status other than 301 was
// returned (go-github only follows 301; e.g. 307/308), or the redirect had no usable Location.
// Callers should treat it as permanent (see IsPermanentClientError) rather than retrying the same
// message immediately; the repository is scanned again the next time vcs-sync publishes it.
var ErrRedirectNotFollowed = errors.New("github redirect not followed")

func WithBaseURL(baseURL *url.URL) ClientOption {
	return func(c *github.Client) {
		c.BaseURL = baseURL
		c.UploadURL = baseURL
	}
}

type RepoClient interface {
	GetLatestRelease(ctx context.Context, owner, repo string) (*github.RepositoryRelease, *github.Response, error)
	GetArchiveLink(
		ctx context.Context,
		owner, repo string,
		archiveformat github.ArchiveFormat,
		opts *github.RepositoryContentGetOptions,
		maxRedirects int,
	) (*url.URL, *github.Response, error)
}

type GitClient interface {
	GetTree(ctx context.Context, owner, repo, sha string, recursive bool) (*github.Tree, *github.Response, error)
	GetBlobRaw(ctx context.Context, owner, repo, sha string) ([]byte, *github.Response, error)
}

type IssuesClient interface {
	Create(ctx context.Context, owner, repo string, issue *github.IssueRequest) (*github.Issue, *github.Response, error)
}

type AppsClient interface {
	ListRepos(ctx context.Context, opts *github.ListOptions) (*github.ListRepositories, *github.Response, error)
	ListInstallations(ctx context.Context, opts *github.ListOptions) ([]*github.Installation, *github.Response, error)
}

type UsersClient interface {
	ListEmails(ctx context.Context, opts *github.ListOptions) ([]*github.UserEmail, *github.Response, error)
	Get(ctx context.Context, user string) (*github.User, *github.Response, error)
}

type Client struct {
	repoClient   RepoClient
	gitClient    GitClient
	issuesClient IssuesClient
	appsClient   AppsClient
	httpClient   *http.Client
}

// NewClient creates a new Github Client. If the token is not empty, it will
// use it as the auth token to make calls.
func NewClient(token string, opts ...ClientOption) *Client {
	return NewClientWithHTTPClient(nil, token, opts...)
}

// NewClientWithHTTPClient creates a new Github Client with a custom HTTP client.
func NewClientWithHTTPClient(httpClient *http.Client, token string, opts ...ClientOption) *Client {
	ghClient := github.NewClient(httpClient)
	if token != "" {
		ghClient = ghClient.WithAuthToken(token)
	}
	for _, opt := range opts {
		opt(ghClient)
	}

	return &Client{
		repoClient:   ghClient.Repositories,
		gitClient:    ghClient.Git,
		issuesClient: ghClient.Issues,
		appsClient:   ghClient.Apps,
		httpClient:   httpClient,
	}
}

// WithArchiveHTTPClient returns a copy of c that downloads repository archives (the codeload
// request in DownloadTarball) with hc. GitHub API calls keep using their existing client.
func (c *Client) WithArchiveHTTPClient(hc *http.Client) *Client {
	clone := *c
	clone.httpClient = hc

	return &clone
}

// NewArchiveDownloadHTTPClient returns an HTTP client for repository archive downloads.
//
// Every download gets its own HTTP/1.1 connection, which is closed when the download ends. With
// the default client, HTTP/2 multiplexes all concurrent downloads onto one shared connection, and
// Go never replaces a connection that stays busy, so one slow connection can slow every download
// for hours. With one connection per download, a slow connection affects only that download.
//
// The client has no overall timeout; callers bound each download with a context deadline.
func NewArchiveDownloadHTTPClient() *http.Client {
	//nolint:exhaustruct // WONTFIX: external struct; unset fields use their defaults.
	return &http.Client{Transport: newArchiveDownloadTransport(nil)}
}

func newArchiveDownloadTransport(tlsConfig *tls.Config) *http.Transport {
	var protocols http.Protocols
	protocols.SetHTTP1(true)

	//nolint:exhaustruct // WONTFIX: external struct; unset fields use their defaults.
	return &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		//nolint:exhaustruct // WONTFIX: external struct.
		DialContext: (&net.Dialer{
			Timeout:   archiveDialTimeout,
			KeepAlive: archiveTCPKeepAlive,
		}).DialContext,
		TLSClientConfig:     tlsConfig,
		TLSHandshakeTimeout: archiveTLSHandshakeTimeout,
		// Bounds the wait for response headers; it does not limit how long the body takes to stream.
		ResponseHeaderTimeout: archiveResponseHeaderTimeout,
		// One request per connection: a finished connection is closed, never reused.
		DisableKeepAlives: true,
		// HTTP/1.1 only, so concurrent downloads never share a connection.
		Protocols: &protocols,
	}
}

// ListAppInstallations returns all installations of the authenticated GitHub App.
func (c *Client) ListAppInstallations(
	ctx context.Context,
	opts *github.ListOptions,
) ([]*github.Installation, error) {
	if c.appsClient == nil {
		return nil, errors.New("apps client not initialized")
	}
	result, _, err := c.appsClient.ListInstallations(ctx, opts)
	if err != nil {
		return nil, err
	}

	return result, nil
}

// ListInstallationRepositories returns all repositories accessible to the installation.
func (c *Client) ListInstallationRepositories(
	ctx context.Context,
	opts *github.ListOptions,
) ([]*github.Repository, error) {
	if c.appsClient == nil {
		return nil, errors.New("apps client not initialized")
	}
	result, _, err := c.appsClient.ListRepos(ctx, opts)
	if err != nil {
		return nil, err
	}
	if result == nil {
		return nil, nil
	}

	return result.Repositories, nil
}

// DownloadTarball downloads a tarball archive stream (.tar.gz) for a repository at a given git ref.
// The caller is responsible for closing the returned ReadCloser.
func (c *Client) DownloadTarball(
	ctx context.Context,
	owner, repo, ref string,
) (io.ReadCloser, error) {
	if c.repoClient == nil {
		return nil, errors.New("repo client not initialized")
	}

	opts := &github.RepositoryContentGetOptions{Ref: ref}
	archiveURL, resp, err := c.repoClient.GetArchiveLink(ctx, owner, repo, github.Tarball, opts, maxArchiveLinkRedirects)
	if err != nil {
		if resp != nil && resp.Response != nil && resp.Body != nil && resp.StatusCode == http.StatusOK {
			return resp.Body, nil
		}

		if resp != nil && resp.Response != nil {
			// go-github's GetArchiveLink reports unexpected HTTP statuses as a plain
			// fmt.Errorf("unexpected status code: ...") instead of a *github.ErrorResponse.
			// Without the HTTP response attached, IsClientError / IsPermanentClientError /
			// IsRateLimitError cannot classify the failure, so permanent errors (e.g. a
			// 403 "Repository access blocked" or a 404) would be retried forever.
			//nolint:exhaustruct // Only Response and Message required for error classification
			ghErr := &github.ErrorResponse{
				Response: sanitizeHTTPResponseForError(resp.Response),
				Message:  err.Error(),
			}

			// A redirect that is still returned after following up to maxArchiveLinkRedirects
			// 301s (or a redirect status go-github does not follow) will not resolve on retry.
			if resp.StatusCode >= http.StatusMultipleChoices && resp.StatusCode < http.StatusBadRequest {
				return nil, fmt.Errorf("failed to get tarball archive link for %s/%s@%s: %w: %w",
					owner, repo, ref, ErrRedirectNotFollowed, ghErr)
			}

			err = ghErr
		}

		return nil, fmt.Errorf("failed to get tarball archive link for %s/%s@%s: %w", owner, repo, ref, err)
	}

	if archiveURL == nil {
		return nil, fmt.Errorf("received nil archive URL for %s/%s@%s", owner, repo, ref)
	}

	// go-github parses the Location header with url.Parse, so a redirect without a Location
	// yields an empty, non-nil URL. Treat it as a redirect we cannot follow instead of a
	// transient download failure that would be retried.
	if archiveURL.Host == "" {
		return nil, fmt.Errorf("received archive URL without a host for %s/%s@%s: %w",
			owner, repo, ref, ErrRedirectNotFollowed)
	}

	httpClient := c.httpClient
	if httpClient == nil {
		httpClient = http.DefaultClient
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, archiveURL.String(), nil)
	if err != nil {
		return nil, fmt.Errorf("failed to create tarball request: %w", sanitizeURLError(err))
	}

	headerWaitStart := time.Now()
	httpResp, err := httpClient.Do(req)
	headerWaitMS := time.Since(headerWaitStart).Milliseconds()
	if err != nil {
		sanitizedErr := sanitizeURLError(err)
		slog.WarnContext(ctx, "tarball archive download request failed",
			"owner", owner,
			"repo", repo,
			"header_wait_ms", headerWaitMS,
			"error", sanitizedErr)

		return nil, fmt.Errorf("failed to download tarball stream: %w", sanitizedErr)
	}

	if httpResp.StatusCode != http.StatusOK {
		_ = httpResp.Body.Close()

		slog.WarnContext(ctx, "tarball archive download returned non-200 status",
			"owner", owner,
			"repo", repo,
			"http_status", httpResp.StatusCode,
			"header_wait_ms", headerWaitMS,
			"retry_after", httpResp.Header.Get(headerRetryAfter),
			"ratelimit_remaining", httpResp.Header.Get(headerRateLimitRemaining),
			"github_request_id", httpResp.Header.Get("X-GitHub-Request-Id"))

		//nolint:exhaustruct // Only StatusCode and Message required for error classification
		return nil, fmt.Errorf("failed to download tarball: %w", &github.ErrorResponse{
			Response: sanitizeHTTPResponseForError(httpResp),
			Message:  fmt.Sprintf("unexpected HTTP status %d", httpResp.StatusCode),
		})
	}

	return httpResp.Body, nil
}

// sanitizeArchiveURLString strips query parameters, fragments, and userinfo from an archive URL so
// short-lived signed download tokens (e.g. codeload ?token=...) are never formatted into errors.
func sanitizeArchiveURLString(rawURL string) string {
	parsed, err := url.Parse(rawURL)
	if err != nil {
		if idx := strings.IndexAny(rawURL, "?#"); idx >= 0 {
			return rawURL[:idx]
		}

		return rawURL
	}

	parsed.RawQuery = ""
	parsed.Fragment = ""
	parsed.ForceQuery = false
	parsed.User = nil

	return parsed.String()
}

// sanitizeURLError redacts query parameters and fragments from *url.Error while preserving the
// underlying error chain for errors.Is / errors.As callers.
func sanitizeURLError(err error) error {
	var urlErr *url.Error
	if !errors.As(err, &urlErr) {
		return err
	}

	return &url.Error{
		Op:  urlErr.Op,
		URL: sanitizeArchiveURLString(urlErr.URL),
		Err: urlErr.Err,
	}
}

// sanitizeHTTPResponseForError returns a shallow copy of resp whose Request.URL has query strings,
// fragments, and userinfo stripped while preserving StatusCode and Header for error classification.
func sanitizeHTTPResponseForError(resp *http.Response) *http.Response {
	if resp == nil {
		return nil
	}

	sanitizedResp := *resp
	if sanitizedResp.Request != nil {
		sanitizedReq := *sanitizedResp.Request
		if sanitizedReq.URL != nil {
			sanitizedURL := *sanitizedReq.URL
			sanitizedURL.RawQuery = ""
			sanitizedURL.Fragment = ""
			sanitizedURL.ForceQuery = false
			sanitizedURL.User = nil
			sanitizedReq.URL = &sanitizedURL
		}
		sanitizedResp.Request = &sanitizedReq
	}

	return &sanitizedResp
}

// UserGitHubClient is a client that receives a token from a user that has installed our GitHub App.
// It uses that token to make requests on behalf of that user to verify things about them.
// It is different from the regular Client which is used for internal operations.
type UserGitHubClient struct {
	usersClient UsersClient
}

// NewUserGitHubClient creates a new UserGitHubClient with the given token.
// Assumes that the token is not empty.
func NewUserGitHubClient(token string, opts ...ClientOption) *UserGitHubClient {
	c := github.NewClient(nil).WithAuthToken(token)

	for _, opt := range opts {
		opt(c)
	}

	return &UserGitHubClient{
		usersClient: c.Users,
	}
}
