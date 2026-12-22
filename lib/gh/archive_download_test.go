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
	"crypto/tls"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/go-github/v79/github"
)

// TestArchiveDownloadTransportUsesFreshHTTP1Connections verifies that archive downloads use
// HTTP/1.1 even against an HTTP/2-capable server, and that no connection is reused across
// downloads, so one slow connection can never be handed to the next download.
func TestArchiveDownloadTransportUsesFreshHTTP1Connections(t *testing.T) {
	t.Parallel()

	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("archive-bytes"))
	}))
	srv.EnableHTTP2 = true
	srv.StartTLS()
	defer srv.Close()

	serverTransport, ok := srv.Client().Transport.(*http.Transport)
	if !ok {
		t.Fatal("unexpected test server transport type")
	}
	// Only trust the test certificate; keep ALPN under the archive transport's control.
	//nolint:exhaustruct // Test-only TLS config.
	tlsConfig := &tls.Config{
		RootCAs:    serverTransport.TLSClientConfig.RootCAs,
		MinVersion: tls.VersionTLS12,
	}
	//nolint:exhaustruct // Test-only client.
	client := &http.Client{Transport: newArchiveDownloadTransport(tlsConfig)}

	for i := range 2 {
		var reused bool
		//nolint:exhaustruct // Only the GotConn hook is needed.
		trace := &httptrace.ClientTrace{
			GotConn: func(info httptrace.GotConnInfo) { reused = info.Reused },
		}
		req, err := http.NewRequestWithContext(
			httptrace.WithClientTrace(context.Background(), trace), http.MethodGet, srv.URL, nil)
		if err != nil {
			t.Fatalf("failed to create request: %v", err)
		}

		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("download %d failed: %v", i, err)
		}
		_, _ = io.ReadAll(resp.Body)
		_ = resp.Body.Close()

		if resp.Proto != "HTTP/1.1" {
			t.Errorf("download %d used %s, want HTTP/1.1", i, resp.Proto)
		}
		if reused {
			t.Errorf("download %d reused a connection, want a fresh connection per download", i)
		}
	}
}

func TestWithArchiveHTTPClient(t *testing.T) {
	t.Parallel()

	original := NewClient("token")
	archiveClient := NewArchiveDownloadHTTPClient()
	withArchive := original.WithArchiveHTTPClient(archiveClient)

	if withArchive.httpClient != archiveClient {
		t.Fatal("WithArchiveHTTPClient did not set the archive download client")
	}
	if original.httpClient != nil {
		t.Fatal("WithArchiveHTTPClient must not modify the original client")
	}
}

func newSignedArchiveTestClient(t *testing.T, srv *httptest.Server, archivePath, queryValue string) *Client {
	t.Helper()

	signedURL, err := url.Parse(srv.URL + archivePath + "?token=" + queryValue + "&sig=ignored")
	if err != nil {
		t.Fatalf("failed to parse signed archive URL: %v", err)
	}

	repoMock := &mockTarballRepoClient{
		getArchiveLinkFunc: func(
			_ context.Context, _, _ string, _ github.ArchiveFormat,
			_ *github.RepositoryContentGetOptions, _ int,
		) (*url.URL, *github.Response, error) {
			return signedURL, nil, nil
		},
	}

	return &Client{
		repoClient:   repoMock,
		gitClient:    nil,
		issuesClient: nil,
		appsClient:   nil,
		httpClient:   srv.Client(),
	}
}

func assertArchiveErrorRedacted(t *testing.T, err error, queryValue, archivePath string) {
	t.Helper()

	if strings.Contains(err.Error(), queryValue) || strings.Contains(err.Error(), "token=") {
		t.Errorf("expected signed token to be redacted from error, got: %s", err.Error())
	}
	if archivePath != "" && !strings.Contains(err.Error(), archivePath) {
		t.Errorf("expected archive path %q to remain in error, got: %s", archivePath, err.Error())
	}
}

func TestDownloadTarballRedactsSignedTokenFromErrors(t *testing.T) {
	t.Parallel()

	const queryValue = "GHSAT0TESTVALUE12345"
	const archivePath = "/owner/repo/legacy.tar.gz/main"

	t.Run("httpClient Do timeout error redacts token and preserves deadline error", func(t *testing.T) {
		t.Parallel()

		srv := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			<-r.Context().Done()
		}))
		defer srv.Close()

		ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
		defer cancel()

		stream, err := newSignedArchiveTestClient(t, srv, archivePath, queryValue).
			DownloadTarball(ctx, "owner", "repo", "main")
		if err == nil {
			_ = stream.Close()
			t.Fatal("expected timeout error, got nil")
		}
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Errorf("expected context.DeadlineExceeded in error chain, got: %v", err)
		}
		assertArchiveErrorRedacted(t, err, queryValue, archivePath)
	})

	t.Run("non-200 404 redacts token and preserves permanent client classification", func(t *testing.T) {
		t.Parallel()

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusNotFound)
		}))
		defer srv.Close()

		stream, err := newSignedArchiveTestClient(t, srv, archivePath, queryValue).
			DownloadTarball(context.Background(), "owner", "repo", "main")
		if err == nil {
			_ = stream.Close()
			t.Fatal("expected 404 error, got nil")
		}
		if !IsPermanentClientError(err) || IsRateLimitError(err) {
			t.Errorf("unexpected error classification for 404 (err: %v)", err)
		}
		assertArchiveErrorRedacted(t, err, queryValue, archivePath)
	})

	t.Run("non-200 429 redacts token and preserves rate-limit classification", func(t *testing.T) {
		t.Parallel()

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Retry-After", "60")
			w.WriteHeader(http.StatusTooManyRequests)
		}))
		defer srv.Close()

		stream, err := newSignedArchiveTestClient(t, srv, archivePath, queryValue).
			DownloadTarball(context.Background(), "owner", "repo", "main")
		if err == nil {
			_ = stream.Close()
			t.Fatal("expected 429 error, got nil")
		}
		if !IsRateLimitError(err) || IsPermanentClientError(err) {
			t.Errorf("unexpected error classification for 429 (err: %v)", err)
		}
		assertArchiveErrorRedacted(t, err, queryValue, archivePath)
	})
}
