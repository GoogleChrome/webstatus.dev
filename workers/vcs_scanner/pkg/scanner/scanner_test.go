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

package scanner

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/GoogleChrome/webstatus.dev/lib/event"
	codescantaskv1 "github.com/GoogleChrome/webstatus.dev/lib/event/codescantask/v1"
	"github.com/GoogleChrome/webstatus.dev/lib/gcpspanner"
	"github.com/GoogleChrome/webstatus.dev/lib/gh"
)

type mockTarballFetcher struct {
	archiveData []byte
	err         error
}

func (m *mockTarballFetcher) DownloadTarball(_ context.Context, _, _, _ string) (io.ReadCloser, error) {
	if m.err != nil {
		return nil, m.err
	}

	return io.NopCloser(bytes.NewReader(m.archiveData)), nil
}

type mockTokenProvider struct {
	token string
	err   error
}

func (m *mockTokenProvider) GetInstallationToken(_ context.Context, _ string) (string, error) {
	return m.token, m.err
}

type mockSpannerSyncer struct {
	syncedSubs       []gcpspanner.CodeSubscriptionInput
	usedAdditiveSync bool
	syncErr          error
	scanLogs         []gcpspanner.CodeSubscriptionScanLog
	logErr           error
}

func (m *mockSpannerSyncer) SynchronizeRepositoryCodeSubscriptions(
	_ context.Context,
	_ gcpspanner.VCSProvider,
	_ string,
	desired []gcpspanner.CodeSubscriptionInput,
) error {
	m.usedAdditiveSync = false
	m.syncedSubs = desired

	return m.syncErr
}

func (m *mockSpannerSyncer) SynchronizeRepositoryCodeSubscriptionsAdditive(
	_ context.Context,
	_ gcpspanner.VCSProvider,
	_ string,
	desired []gcpspanner.CodeSubscriptionInput,
) error {
	m.usedAdditiveSync = true
	m.syncedSubs = desired

	return m.syncErr
}

func (m *mockSpannerSyncer) InsertCodeSubscriptionScanLog(
	_ context.Context,
	log gcpspanner.CodeSubscriptionScanLog,
) error {
	m.scanLogs = append(m.scanLogs, log)

	return m.logErr
}

func createTarGzArchive(files map[string][]byte) []byte {
	var buf bytes.Buffer
	gzw := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gzw)

	for name, content := range files {
		//nolint:exhaustruct
		hdr := &tar.Header{
			Name:     "repo-root-dir/" + name,
			Mode:     0o600,
			Size:     int64(len(content)),
			Typeflag: tar.TypeReg,
		}
		if err := tw.WriteHeader(hdr); err != nil {
			panic(err)
		}
		if _, err := tw.Write(content); err != nil {
			panic(err)
		}
	}

	if err := tw.Close(); err != nil {
		panic(err)
	}
	if err := gzw.Close(); err != nil {
		panic(err)
	}

	return buf.Bytes()
}

func sampleTask() codescantaskv1.CodeScanTaskEvent {
	return codescantaskv1.CodeScanTaskEvent{
		VCSProvider:        "github",
		VCSInstallationID:  "12345",
		VCSRepositoryID:    "67890",
		RepositoryFullName: "GoogleChrome/webstatus.dev",
		CommitSHA:          "abcdef1234567890abcdef1234567890abcdef12",
		Branch:             "refs/heads/main",
		IsDefaultBranch:    true,
		ModifiedFiles:      nil,
	}
}

func TestProcessTask(t *testing.T) {
	t.Parallel()

	tsFileContent := `
// TODO(baseline/css-subgrid): enable subgrid
function enableSubgrid() {}
`
	cssFileContent := `
/* TODO(baseline/view-transitions): anim */
.page { view-transition-name: root; }
`
	archiveBytes := createTarGzArchive(map[string][]byte{
		"src/index.ts":    []byte(tsFileContent),
		"styles/main.css": []byte(cssFileContent),
		"assets/logo.png": []byte("fake-binary-png-data"),
	})

	fetcher := &mockTarballFetcher{archiveData: archiveBytes, err: nil}
	tp := &mockTokenProvider{token: "mock-token", err: nil}
	//nolint:exhaustruct // Zero-valued test helper struct.
	syncer := &mockSpannerSyncer{}

	s := NewScanner(tp, func(_ string) TarballFetcher { return fetcher }, syncer)

	err := s.ProcessTask(context.Background(), sampleTask())
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if len(syncer.syncedSubs) != 2 {
		t.Fatalf("expected 2 subscriptions synced, got %d", len(syncer.syncedSubs))
	}

	if len(syncer.scanLogs) != 1 {
		t.Fatalf("expected 1 scan log, got %d", len(syncer.scanLogs))
	}
	log := syncer.scanLogs[0]
	if log.ScanStatus != gcpspanner.ScanStatusSuccess {
		t.Errorf("log.ScanStatus = %v, want SUCCESS", log.ScanStatus)
	}
	if log.FilesScanned != 2 {
		t.Errorf("log.FilesScanned = %d, want 2", log.FilesScanned)
	}
	if log.DirectivesFound != 2 {
		t.Errorf("log.DirectivesFound = %d, want 2", log.DirectivesFound)
	}
}

func TestProcessTaskDeletedBranch(t *testing.T) {
	t.Parallel()

	fetcher := &mockTarballFetcher{archiveData: nil, err: nil}
	//nolint:exhaustruct // Zero-valued test helper struct.
	syncer := &mockSpannerSyncer{}
	s := NewScanner(nil, func(_ string) TarballFetcher { return fetcher }, syncer)

	task := sampleTask()
	task.CommitSHA = DeletedBranchSHA

	err := s.ProcessTask(context.Background(), task)
	if err != nil {
		t.Fatalf("expected nil error on deleted branch, got %v", err)
	}
}

func TestProcessTaskNonDefaultBranch(t *testing.T) {
	t.Parallel()

	fetcher := &mockTarballFetcher{archiveData: nil, err: nil}
	//nolint:exhaustruct // Zero-valued test helper struct.
	syncer := &mockSpannerSyncer{}
	s := NewScanner(nil, func(_ string) TarballFetcher { return fetcher }, syncer)

	task := sampleTask()
	task.IsDefaultBranch = false

	err := s.ProcessTask(context.Background(), task)
	if err != nil {
		t.Fatalf("expected nil error on non-default branch, got %v", err)
	}
}

func TestProcessTaskTarballDownloadError(t *testing.T) {
	t.Parallel()

	expectedErr := errors.New("tarball download failed")
	fetcher := &mockTarballFetcher{archiveData: nil, err: expectedErr}
	//nolint:exhaustruct // Zero-valued test helper struct.
	syncer := &mockSpannerSyncer{}
	s := NewScanner(nil, func(_ string) TarballFetcher { return fetcher }, syncer)

	err := s.ProcessTask(context.Background(), sampleTask())
	if err == nil {
		t.Fatalf("expected tarball download error, got nil")
	}
	if !errors.Is(err, event.ErrTransientFailure) {
		t.Errorf("expected ErrTransientFailure, got %v", err)
	}

	if len(syncer.scanLogs) != 1 {
		t.Fatalf("expected 1 scan log recorded for failed scan, got %d", len(syncer.scanLogs))
	}
	if syncer.scanLogs[0].ScanStatus != gcpspanner.ScanStatusFailed {
		t.Errorf("scan log status = %v, want FAILED", syncer.scanLogs[0].ScanStatus)
	}
}

func TestProcessTaskTokenProviderError(t *testing.T) {
	t.Parallel()

	expectedErr := errors.New("token provider expired")
	tp := &mockTokenProvider{token: "", err: expectedErr}
	fetcher := &mockTarballFetcher{archiveData: nil, err: nil}
	//nolint:exhaustruct // Zero-valued test helper struct.
	syncer := &mockSpannerSyncer{}
	s := NewScanner(tp, func(_ string) TarballFetcher { return fetcher }, syncer)

	err := s.ProcessTask(context.Background(), sampleTask())
	if err == nil {
		t.Fatalf("expected token provider error, got nil")
	}
	if !errors.Is(err, event.ErrTransientFailure) {
		t.Errorf("expected ErrTransientFailure, got %v", err)
	}

	if len(syncer.scanLogs) != 1 {
		t.Fatalf("expected 1 scan log recorded for failed scan, got %d", len(syncer.scanLogs))
	}
	if syncer.scanLogs[0].ScanStatus != gcpspanner.ScanStatusFailed {
		t.Errorf("scan log status = %v, want FAILED", syncer.scanLogs[0].ScanStatus)
	}
}

//nolint:exhaustruct
func TestProcessTaskTarballDownloadClientErrorNotRetried(t *testing.T) {
	t.Parallel()

	clientErr := gh.NewHTTPErrorResponseForTest(http.StatusNotFound, "Not Found")
	fetcher := &mockTarballFetcher{archiveData: nil, err: clientErr}
	//nolint:exhaustruct // Zero-valued test helper struct.
	syncer := &mockSpannerSyncer{}
	s := NewScanner(nil, func(_ string) TarballFetcher { return fetcher }, syncer)

	err := s.ProcessTask(context.Background(), sampleTask())
	if err == nil {
		t.Fatalf("expected tarball download error, got nil")
	}
	if errors.Is(err, event.ErrTransientFailure) {
		t.Errorf("expected non-transient error for 404 client error, but got ErrTransientFailure")
	}

	if len(syncer.scanLogs) != 1 {
		t.Fatalf("expected 1 scan log recorded for failed scan, got %d", len(syncer.scanLogs))
	}
	if syncer.scanLogs[0].ScanStatus != gcpspanner.ScanStatusFailed {
		t.Errorf("scan log status = %v, want FAILED", syncer.scanLogs[0].ScanStatus)
	}
}

//nolint:exhaustruct
func TestProcessTaskTarballDownloadServerErrorRetried(t *testing.T) {
	t.Parallel()

	serverErr := gh.NewHTTPErrorResponseForTest(http.StatusServiceUnavailable, "Service Unavailable")
	fetcher := &mockTarballFetcher{archiveData: nil, err: serverErr}
	//nolint:exhaustruct // Zero-valued test helper struct.
	syncer := &mockSpannerSyncer{}
	s := NewScanner(nil, func(_ string) TarballFetcher { return fetcher }, syncer)

	err := s.ProcessTask(context.Background(), sampleTask())
	if err == nil {
		t.Fatalf("expected tarball download error, got nil")
	}
	if !errors.Is(err, event.ErrTransientFailure) {
		t.Errorf("expected ErrTransientFailure for 503 server error, got %v", err)
	}

	if len(syncer.scanLogs) != 1 {
		t.Fatalf("expected 1 scan log recorded for failed scan, got %d", len(syncer.scanLogs))
	}
	if syncer.scanLogs[0].ScanStatus != gcpspanner.ScanStatusFailed {
		t.Errorf("scan log status = %v, want FAILED", syncer.scanLogs[0].ScanStatus)
	}
}

//nolint:exhaustruct
func TestProcessTaskTokenProviderClientErrorNotRetried(t *testing.T) {
	t.Parallel()

	clientErr := gh.NewHTTPErrorResponseForTest(http.StatusUnauthorized, "Bad credentials")
	tp := &mockTokenProvider{token: "", err: clientErr}
	fetcher := &mockTarballFetcher{archiveData: nil, err: nil}
	//nolint:exhaustruct // Zero-valued test helper struct.
	syncer := &mockSpannerSyncer{}
	s := NewScanner(tp, func(_ string) TarballFetcher { return fetcher }, syncer)

	err := s.ProcessTask(context.Background(), sampleTask())
	if err == nil {
		t.Fatalf("expected token provider error, got nil")
	}
	if errors.Is(err, event.ErrTransientFailure) {
		t.Errorf("expected non-transient error for 401 client error, but got ErrTransientFailure")
	}

	if len(syncer.scanLogs) != 1 {
		t.Fatalf("expected 1 scan log recorded for failed scan, got %d", len(syncer.scanLogs))
	}
	if syncer.scanLogs[0].ScanStatus != gcpspanner.ScanStatusFailed {
		t.Errorf("scan log status = %v, want FAILED", syncer.scanLogs[0].ScanStatus)
	}
}

// stalledArchive is an archive download that never sends data until its request is canceled.
type stalledArchive struct {
	done <-chan struct{}
}

func (a stalledArchive) Read(_ []byte) (int, error) {
	<-a.done

	return 0, context.DeadlineExceeded
}

func (a stalledArchive) Close() error { return nil }

type stalledTarballFetcher struct{}

func (f stalledTarballFetcher) DownloadTarball(ctx context.Context, _, _, _ string) (io.ReadCloser, error) {
	return stalledArchive{done: ctx.Done()}, nil
}

func TestProcessTaskStalledDownloadTimesOut(t *testing.T) {
	t.Parallel()

	//nolint:exhaustruct // Zero-valued test helper struct.
	syncer := &mockSpannerSyncer{}
	s := NewScanner(nil, func(_ string) TarballFetcher { return stalledTarballFetcher{} }, syncer)
	s.scanTimeout = 50 * time.Millisecond

	start := time.Now()
	err := s.ProcessTask(context.Background(), sampleTask())
	if err == nil {
		t.Fatal("expected an error for a stalled download, got nil")
	}
	if !errors.Is(err, event.ErrTransientFailure) {
		t.Errorf("expected stalled download timeout to be ErrTransientFailure, got: %v", err)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("ProcessTask took %v; a stalled download must be cut off by the scan timeout", elapsed)
	}

	if syncer.syncedSubs != nil {
		t.Errorf("a timed-out scan must not sync partial results, got %v", syncer.syncedSubs)
	}
	// The failure is recorded even though the scan's own deadline expired.
	if len(syncer.scanLogs) != 1 || syncer.scanLogs[0].ScanStatus != gcpspanner.ScanStatusFailed {
		t.Fatalf("expected 1 FAILED scan log, got %+v", syncer.scanLogs)
	}
}

func TestProcessTaskRedactsTokenInScanLog(t *testing.T) {
	t.Parallel()

	const queryVal = "GHSAT0TESTVALUE999"
	rawErr := errors.New(
		`Get "https://codeload.github.com/o/r/legacy.tar.gz/main?token=` + queryVal + `&other=1": timeout`,
	)
	fetcher := &mockTarballFetcher{archiveData: nil, err: rawErr}
	//nolint:exhaustruct // Zero-valued test helper struct.
	syncer := &mockSpannerSyncer{}
	s := NewScanner(nil, func(_ string) TarballFetcher { return fetcher }, syncer)

	err := s.ProcessTask(context.Background(), sampleTask())
	if err == nil {
		t.Fatal("expected download error, got nil")
	}
	if len(syncer.scanLogs) != 1 || syncer.scanLogs[0].ErrorMessage == nil {
		t.Fatalf("expected 1 scan log with ErrorMessage, got %+v", syncer.scanLogs)
	}

	gotMsg := *syncer.scanLogs[0].ErrorMessage
	if strings.Contains(gotMsg, queryVal) {
		t.Errorf("scan log ErrorMessage leaked query value: %s", gotMsg)
	}
	if !strings.Contains(gotMsg, "token=[REDACTED]&other=1") {
		t.Errorf("scan log ErrorMessage = %q, want token=[REDACTED]&other=1", gotMsg)
	}
}

func createOrderedTarGzArchive(entries []struct {
	name    string
	content []byte
}) []byte {
	var buf bytes.Buffer
	gzw := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gzw)

	for _, e := range entries {
		//nolint:exhaustruct
		hdr := &tar.Header{
			Name:     "repo-root-dir/" + e.name,
			Mode:     0o600,
			Size:     int64(len(e.content)),
			Typeflag: tar.TypeReg,
		}
		if err := tw.WriteHeader(hdr); err != nil {
			panic(err)
		}
		if _, err := tw.Write(e.content); err != nil {
			panic(err)
		}
	}

	if err := tw.Close(); err != nil {
		panic(err)
	}
	if err := gzw.Close(); err != nil {
		panic(err)
	}

	return buf.Bytes()
}

func assertTruncatedAdditiveSync(t *testing.T, syncer *mockSpannerSyncer, reason string) {
	t.Helper()

	if !syncer.usedAdditiveSync {
		t.Errorf("expected additive sync for %s truncated scan", reason)
	}
	if len(syncer.scanLogs) != 1 || syncer.scanLogs[0].ScanStatus != gcpspanner.ScanStatusTruncated {
		t.Fatalf("expected TRUNCATED scan log for %s, got %+v", reason, syncer.scanLogs)
	}
}

func TestProcessTaskTruncatedByLimitsUsesAdditiveSync(t *testing.T) {
	t.Parallel()

	testCases := []struct {
		name      string
		archive   []byte
		configure func(*Scanner)
	}{
		{
			name: "max_files",
			archive: createOrderedTarGzArchive([]struct {
				name    string
				content []byte
			}{
				{name: "a.ts", content: []byte("// TODO(baseline/popover): a\n")},
				{name: "b.ts", content: []byte("// TODO(baseline/subgrid): b\n")},
			}),
			configure: func(s *Scanner) { s.maxScannedFiles = 1 },
		},
		{
			name: "max_bytes",
			archive: createOrderedTarGzArchive([]struct {
				name    string
				content []byte
			}{
				{name: "a.ts", content: []byte("// TODO(baseline/popover): a\n")},
				{name: "b.ts", content: []byte("// TODO(baseline/subgrid): " + strings.Repeat("x", 100) + "\n")},
			}),
			configure: func(s *Scanner) { s.maxScanTotalBytes = 64 },
		},
		{
			name: "max_decompressed_bytes",
			archive: createOrderedTarGzArchive([]struct {
				name    string
				content []byte
			}{
				{name: "a.ts", content: []byte("// TODO(baseline/popover): a\n")},
				{name: "assets/big.bin", content: bytes.Repeat([]byte("A"), 8192)},
				{name: "b.ts", content: []byte("// TODO(baseline/subgrid): b\n")},
			}),
			configure: func(s *Scanner) { s.maxDecompressedArchiveBytes = 2048 },
		},
		{
			name: "max_decompressed_bytes_in_parser",
			archive: createOrderedTarGzArchive([]struct {
				name    string
				content []byte
			}{
				{name: "a.ts", content: []byte("// TODO(baseline/popover): a\n")},
				{name: "b.ts", content: []byte("// " + strings.Repeat("x", 4096) + "\n")},
			}),
			configure: func(s *Scanner) { s.maxDecompressedArchiveBytes = 2048 },
		},
	}

	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			fetcher := &mockTarballFetcher{archiveData: tc.archive, err: nil}
			//nolint:exhaustruct // Zero-valued mock.
			syncer := &mockSpannerSyncer{}
			s := NewScanner(nil, func(_ string) TarballFetcher { return fetcher }, syncer)
			tc.configure(s)

			if err := s.ProcessTask(context.Background(), sampleTask()); err != nil {
				t.Fatalf("ProcessTask failed: %v", err)
			}
			assertTruncatedAdditiveSync(t, syncer, tc.name)
		})
	}
}

func TestProcessTaskMaxOccurrencesCappedStillUsesFullSync(t *testing.T) {
	t.Parallel()

	content := strings.Join([]string{
		"// TODO(baseline/popover): one",
		"// TODO(baseline/popover): two",
		"// TODO(baseline/popover): three",
	}, "\n")
	archive := createTarGzArchive(map[string][]byte{"a.ts": []byte(content)})
	fetcher := &mockTarballFetcher{archiveData: archive, err: nil}
	//nolint:exhaustruct // Zero-valued mock.
	syncer := &mockSpannerSyncer{}
	s := NewScanner(nil, func(_ string) TarballFetcher { return fetcher }, syncer)
	s.maxOccurrencesPerSub = 2

	if err := s.ProcessTask(context.Background(), sampleTask()); err != nil {
		t.Fatalf("ProcessTask failed: %v", err)
	}
	if syncer.usedAdditiveSync {
		t.Error("expected full sync when only max_occurrences is hit (all files and distinct queries scanned)")
	}
	if len(syncer.scanLogs) != 1 || syncer.scanLogs[0].ScanStatus != gcpspanner.ScanStatusTruncated {
		t.Fatalf("expected TRUNCATED scan log for max_occurrences, got %+v", syncer.scanLogs)
	}
	if len(syncer.syncedSubs) != 1 || len(syncer.syncedSubs[0].Occurrences) != 2 {
		t.Fatalf("expected 1 subscription with 2 occurrences, got %+v", syncer.syncedSubs)
	}
}

func TestProcessTaskMaxOccurrencesCombinedWithRepoCapsUsesAdditiveSync(t *testing.T) {
	t.Parallel()

	t.Run("max_occurrences_and_max_files", func(t *testing.T) {
		t.Parallel()

		archive := createOrderedTarGzArchive([]struct {
			name    string
			content []byte
		}{
			{
				name: "a.ts",
				content: []byte(strings.Join([]string{
					"// TODO(baseline/popover): one",
					"// TODO(baseline/popover): two",
				}, "\n")),
			},
			{name: "b.ts", content: []byte("// TODO(baseline/subgrid): b\n")},
		})
		fetcher := &mockTarballFetcher{archiveData: archive, err: nil}
		//nolint:exhaustruct // Zero-valued mock.
		syncer := &mockSpannerSyncer{}
		s := NewScanner(nil, func(_ string) TarballFetcher { return fetcher }, syncer)
		s.maxOccurrencesPerSub = 1
		s.maxScannedFiles = 1

		if err := s.ProcessTask(context.Background(), sampleTask()); err != nil {
			t.Fatalf("ProcessTask failed: %v", err)
		}
		assertTruncatedAdditiveSync(t, syncer, "max_occurrences+max_files")
	})

	t.Run("max_occurrences_and_max_subscriptions", func(t *testing.T) {
		t.Parallel()

		content := strings.Join([]string{
			"// TODO(baseline/alpha): one",
			"// TODO(baseline/alpha): two",
			"// TODO(baseline/beta): one",
		}, "\n")
		archive := createTarGzArchive(map[string][]byte{"a.ts": []byte(content)})
		//nolint:exhaustruct // Zero-valued mock.
		syncer := &mockSpannerSyncer{}
		s := NewScanner(nil, func(_ string) TarballFetcher {
			return &mockTarballFetcher{archiveData: archive, err: nil}
		}, syncer)
		s.maxOccurrencesPerSub = 1
		s.maxSubscriptionsPerRepo = 1

		scanRes, err := s.scanTarballStream(context.Background(), "owner/repo", bytes.NewReader(archive))
		if err != nil {
			t.Fatalf("scanTarballStream failed: %v", err)
		}
		buildRes := s.buildSubscriptions(sampleTask(), gcpspanner.VCSProviderGitHub, scanRes)
		if !buildRes.useAdditiveSync {
			t.Error("expected useAdditiveSync=true when max_subscriptions is hit after max_occurrences")
		}
		if buildRes.truncationReason != truncationReasonMaxSubscriptions {
			t.Errorf("truncationReason = %q, want %q", buildRes.truncationReason, truncationReasonMaxSubscriptions)
		}
	})
}

func TestProcessTaskOversizedBlobSkippedWithoutTrippingCaps(t *testing.T) {
	t.Parallel()

	archive := createOrderedTarGzArchive([]struct {
		name    string
		content []byte
	}{
		{name: "dist/bundle.js", content: bytes.Repeat([]byte("a"), 512)},
		{name: "src/app.ts", content: []byte("// TODO(baseline/popover): ok\n")},
	})
	fetcher := &mockTarballFetcher{archiveData: archive, err: nil}
	//nolint:exhaustruct // Zero-valued mock.
	syncer := &mockSpannerSyncer{}
	s := NewScanner(nil, func(_ string) TarballFetcher { return fetcher }, syncer)
	s.maxBlobSizeBytes = 128
	s.maxScanTotalBytes = 256
	s.maxScannedFiles = 1

	if err := s.ProcessTask(context.Background(), sampleTask()); err != nil {
		t.Fatalf("ProcessTask failed: %v", err)
	}
	if syncer.usedAdditiveSync {
		t.Error("expected full sync when oversized blob is skipped before cap checks")
	}
	if len(syncer.scanLogs) != 1 || syncer.scanLogs[0].ScanStatus != gcpspanner.ScanStatusSuccess {
		t.Fatalf("expected SUCCESS scan log, got %+v", syncer.scanLogs)
	}
	if syncer.scanLogs[0].FilesScanned != 1 {
		t.Errorf("FilesScanned = %d, want 1", syncer.scanLogs[0].FilesScanned)
	}
	if len(syncer.syncedSubs) != 1 || syncer.syncedSubs[0].TargetQuery != "id:popover" {
		t.Fatalf("expected [id:popover] synced, got %+v", syncer.syncedSubs)
	}
}

func TestProcessTaskMaxSubscriptionsCapIsDeterministic(t *testing.T) {
	t.Parallel()

	features := []string{"zeta", "alpha", "mu", "beta", "gamma"}
	lines := make([]string, 0, len(features))
	for _, feature := range features {
		lines = append(lines, fmt.Sprintf("// TODO(baseline/%s): test", feature))
	}
	archive := createTarGzArchive(map[string][]byte{"a.ts": []byte(strings.Join(lines, "\n"))})
	wantQueries := []string{"id:alpha", "id:beta", "id:gamma"}

	for range 5 {
		fetcher := &mockTarballFetcher{archiveData: archive, err: nil}
		//nolint:exhaustruct // Zero-valued mock.
		syncer := &mockSpannerSyncer{}
		s := NewScanner(nil, func(_ string) TarballFetcher { return fetcher }, syncer)
		s.maxSubscriptionsPerRepo = 3

		if err := s.ProcessTask(context.Background(), sampleTask()); err != nil {
			t.Fatalf("ProcessTask failed: %v", err)
		}
		assertTruncatedAdditiveSync(t, syncer, "max_subscriptions")
		gotQueries := make([]string, 0, len(syncer.syncedSubs))
		for _, sub := range syncer.syncedSubs {
			gotQueries = append(gotQueries, sub.TargetQuery)
		}
		if !slices.Equal(gotQueries, wantQueries) {
			t.Fatalf("got queries %v, want deterministic sorted %v", gotQueries, wantQueries)
		}
	}
}

type failingReader struct {
	err error
}

func (f failingReader) Read(_ []byte) (int, error) { return 0, f.err }
func (f failingReader) Close() error               { return nil }

type mockNetError struct{}

func (mockNetError) Error() string   { return "connection reset by peer" }
func (mockNetError) Timeout() bool   { return false }
func (mockNetError) Temporary() bool { return true }

type customStreamFetcher struct {
	stream io.ReadCloser
}

func (f customStreamFetcher) DownloadTarball(_ context.Context, _, _, _ string) (io.ReadCloser, error) {
	return f.stream, nil
}

func TestProcessTaskStreamErrorClassification(t *testing.T) {
	t.Parallel()

	// Build a valid gzip payload containing corrupt tar header bytes to trigger tar.ErrHeader.
	var corruptTarBuf bytes.Buffer
	gzw := gzip.NewWriter(&corruptTarBuf)
	_, _ = gzw.Write(bytes.Repeat([]byte{0xFF}, 1024))
	_ = gzw.Close()

	// Build a truncated gzip stream to trigger io.ErrUnexpectedEOF.
	validArchive := createTarGzArchive(map[string][]byte{
		"a.ts": []byte("// TODO(baseline/popover): " + strings.Repeat("z", 200)),
	})
	truncatedArchive := validArchive[:len(validArchive)/2]

	// Build a valid gzip payload with a corrupted CRC32 trailer to trigger gzip.ErrChecksum.
	corruptChecksumArchive := slices.Clone(validArchive)
	corruptChecksumArchive[len(corruptChecksumArchive)-6] ^= 0xFF

	testCases := []struct {
		name          string
		stream        io.ReadCloser
		wantTransient bool
	}{
		{
			name:          "corrupt non-gzip header is permanent",
			stream:        io.NopCloser(bytes.NewReader([]byte("not-a-gzip-stream"))),
			wantTransient: false,
		},
		{
			name:          "corrupt gzip checksum trailer is permanent",
			stream:        io.NopCloser(bytes.NewReader(corruptChecksumArchive)),
			wantTransient: false,
		},
		{
			name:          "corrupt tar header inside valid gzip is permanent",
			stream:        io.NopCloser(bytes.NewReader(corruptTarBuf.Bytes())),
			wantTransient: false,
		},
		{
			name:          "empty 0-byte archive stream (io.EOF) is transient",
			stream:        io.NopCloser(bytes.NewReader(nil)),
			wantTransient: true,
		},
		{
			name:          "truncated gzip stream (ErrUnexpectedEOF) is transient",
			stream:        io.NopCloser(bytes.NewReader(truncatedArchive)),
			wantTransient: true,
		},
		{
			name:          "network read error during stream is transient",
			stream:        failingReader{err: mockNetError{}},
			wantTransient: true,
		},
	}

	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			//nolint:exhaustruct // Zero-valued mock.
			syncer := &mockSpannerSyncer{}
			s := NewScanner(nil, func(_ string) TarballFetcher {
				return customStreamFetcher{stream: tc.stream}
			}, syncer)

			err := s.ProcessTask(context.Background(), sampleTask())
			if err == nil {
				t.Fatal("expected stream error, got nil")
			}
			gotTransient := errors.Is(err, event.ErrTransientFailure)
			if gotTransient != tc.wantTransient {
				t.Errorf("errors.Is(ErrTransientFailure) = %v, want %v (err: %v)",
					gotTransient, tc.wantTransient, err)
			}
		})
	}
}

type statefulSpannerSyncer struct {
	subs map[string]gcpspanner.CodeSubscriptionInput
}

func (m *statefulSpannerSyncer) SynchronizeRepositoryCodeSubscriptions(
	_ context.Context,
	_ gcpspanner.VCSProvider,
	_ string,
	desired []gcpspanner.CodeSubscriptionInput,
) error {
	next := make(map[string]gcpspanner.CodeSubscriptionInput, len(desired))
	for _, sub := range desired {
		next[sub.TargetQuery] = sub
	}
	m.subs = next

	return nil
}

func (m *statefulSpannerSyncer) SynchronizeRepositoryCodeSubscriptionsAdditive(
	_ context.Context,
	_ gcpspanner.VCSProvider,
	_ string,
	desired []gcpspanner.CodeSubscriptionInput,
) error {
	if m.subs == nil {
		m.subs = make(map[string]gcpspanner.CodeSubscriptionInput, len(desired))
	}
	for _, sub := range desired {
		m.subs[sub.TargetQuery] = sub
	}

	return nil
}

func (m *statefulSpannerSyncer) InsertCodeSubscriptionScanLog(
	_ context.Context,
	_ gcpspanner.CodeSubscriptionScanLog,
) error {
	return nil
}

func TestProcessTaskMultiStepPartialUpdatesAndHealing(t *testing.T) {
	t.Parallel()

	var currentArchive []byte
	syncer := &statefulSpannerSyncer{subs: nil}
	s := NewScanner(nil, func(_ string) TarballFetcher {
		return &mockTarballFetcher{archiveData: currentArchive, err: nil}
	}, syncer)

	// Step 1 (Full scan): discover popover and subgrid.
	currentArchive = createOrderedTarGzArchive([]struct {
		name    string
		content []byte
	}{
		{name: "a.ts", content: []byte("// TODO(baseline/popover): line1\n")},
		{name: "b.ts", content: []byte("// TODO(baseline/subgrid): line1\n")},
	})
	if err := s.ProcessTask(context.Background(), sampleTask()); err != nil {
		t.Fatalf("step 1 full scan failed: %v", err)
	}
	if len(syncer.subs) != 2 {
		t.Fatalf("step 1: got %d subs, want 2", len(syncer.subs))
	}

	// Step 2 (Truncated additive scan with repo edits): popover moves to line 2, dialog added, b.ts past cutoff.
	s.maxScannedFiles = 1
	currentArchive = createOrderedTarGzArchive([]struct {
		name    string
		content []byte
	}{
		{name: "a.ts", content: []byte("\n// TODO(baseline/popover): line2\n// TODO(baseline/dialog): new\n")},
		{name: "b.ts", content: []byte("// TODO(baseline/subgrid): line1\n")},
	})
	if err := s.ProcessTask(context.Background(), sampleTask()); err != nil {
		t.Fatalf("step 2 partial scan failed: %v", err)
	}
	if len(syncer.subs) != 3 {
		t.Fatalf("step 2: got %d subs, want 3 (popover updated, dialog added, subgrid preserved)", len(syncer.subs))
	}
	if gotLine := syncer.subs["id:popover"].Occurrences[0].LineNumber; gotLine != 2 {
		t.Errorf("step 2: popover line = %d, want 2", gotLine)
	}
	if _, ok := syncer.subs["id:subgrid"]; !ok {
		t.Error("step 2: expected unvisited id:subgrid to remain active during truncated scan")
	}

	// Step 3 (Truncated additive scan with 0 directives before cutoff): preserves all existing subs.
	currentArchive = createOrderedTarGzArchive([]struct {
		name    string
		content []byte
	}{
		{name: "0.ts", content: []byte("export const x = 1;\n")},
		{name: "a.ts", content: []byte("// TODO(baseline/popover): line2\n")},
	})
	if err := s.ProcessTask(context.Background(), sampleTask()); err != nil {
		t.Fatalf("step 3 empty-prefix partial scan failed: %v", err)
	}
	if len(syncer.subs) != 3 {
		t.Fatalf("step 3: got %d subs, want 3 preserved on empty additive scan", len(syncer.subs))
	}

	// Step 4 (Full scan healing): subgrid removed from repo -> obsoleted by full sync.
	s.maxScannedFiles = MaxScannedFiles
	currentArchive = createOrderedTarGzArchive([]struct {
		name    string
		content []byte
	}{
		{name: "a.ts", content: []byte("// TODO(baseline/popover): line2\n// TODO(baseline/dialog): new\n")},
	})
	if err := s.ProcessTask(context.Background(), sampleTask()); err != nil {
		t.Fatalf("step 4 full healing scan failed: %v", err)
	}
	if len(syncer.subs) != 2 {
		t.Fatalf("step 4: got %d subs, want 2 after full healing scan", len(syncer.subs))
	}
	if _, ok := syncer.subs["id:subgrid"]; ok {
		t.Error("step 4: expected removed id:subgrid to be obsoleted on full scan")
	}
}
