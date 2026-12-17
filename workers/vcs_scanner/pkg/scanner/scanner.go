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
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/GoogleChrome/webstatus.dev/lib/codescan"
	"github.com/GoogleChrome/webstatus.dev/lib/event"
	codescantaskv1 "github.com/GoogleChrome/webstatus.dev/lib/event/codescantask/v1"
	"github.com/GoogleChrome/webstatus.dev/lib/gcpspanner"
	"github.com/GoogleChrome/webstatus.dev/lib/gh"
	"github.com/google/uuid"
)

const (
	MaxBlobSizeBytes        int64 = 1024 * 1024       // 1MB per file
	MaxScanTotalBytes       int64 = 100 * 1024 * 1024 // 100MB aggregate scan limit
	MaxScannedFiles         int64 = 10_000            // Maximum files to scan per tarball
	MaxSubscriptionsPerRepo int   = 500
	DeletedBranchSHA              = "0000000000000000000000000000000000000000"
)

// defaultScanTimeout bounds fetching the installation token, downloading the archive, and parsing
// it, so a stuck download can't hold its Pub/Sub message for up to an hour. Scans normally take
// about a second; the slowest seen take under 20 seconds.
const defaultScanTimeout = 3 * time.Minute

type TarballFetcher interface {
	DownloadTarball(ctx context.Context, owner, repo, ref string) (io.ReadCloser, error)
}

type TokenProvider interface {
	GetInstallationToken(ctx context.Context, installationID string) (string, error)
}

type ClientFactory func(token string) TarballFetcher

type SpannerSyncer interface {
	SynchronizeRepositoryCodeSubscriptions(
		ctx context.Context,
		provider gcpspanner.VCSProvider,
		repoID string,
		subs []gcpspanner.CodeSubscriptionInput,
	) error
	InsertCodeSubscriptionScanLog(ctx context.Context, scanLog gcpspanner.CodeSubscriptionScanLog) error
}

type Scanner struct {
	tokenProvider TokenProvider
	clientFactory ClientFactory
	spannerSyncer SpannerSyncer
	scanTimeout   time.Duration
}

func NewScanner(
	tokenProvider TokenProvider,
	clientFactory ClientFactory,
	spannerSyncer SpannerSyncer,
) *Scanner {
	if clientFactory == nil {
		// Each archive download gets its own short-lived connection instead of sharing one
		// HTTP/2 connection, so one slow connection can't slow down every scan.
		archiveHTTPClient := gh.NewArchiveDownloadHTTPClient()
		clientFactory = func(token string) TarballFetcher {
			return gh.NewClient(token).WithArchiveHTTPClient(archiveHTTPClient)
		}
	}

	return &Scanner{
		tokenProvider: tokenProvider,
		clientFactory: clientFactory,
		spannerSyncer: spannerSyncer,
		scanTimeout:   defaultScanTimeout,
	}
}

func splitOwnerRepo(fullName string) (string, string) {
	parts := strings.SplitN(fullName, "/", 2)
	if len(parts) == 2 {
		return parts[0], parts[1]
	}

	return "", fullName
}

func stripTarRootPrefix(path string) string {
	parts := strings.SplitN(path, "/", 2)
	if len(parts) < 2 {
		return ""
	}

	return parts[1]
}

func mapVCSProvider(provider codescantaskv1.VCSProvider) (gcpspanner.VCSProvider, error) {
	switch provider {
	case codescantaskv1.VCSProviderGitHub:
		return gcpspanner.VCSProviderGitHub, nil
	default:
		return "", fmt.Errorf("%w: unsupported vcs provider '%s'", gcpspanner.ErrUnknownVCSProvider, provider)
	}
}

// redactSensitiveQueryParams scrubs sensitive query parameter values (such as signed archive
// ?token= parameters) from error strings as defense in depth before persisting to Spanner.
func redactSensitiveQueryParams(msg string) string {
	const redactedPlaceholder = "[REDACTED]"
	sensitiveKeys := []string{"token=", "access_token=", "signature=", "sig="}

	lower := strings.ToLower(msg)
	var b strings.Builder
	b.Grow(len(msg))

	i := 0
	for i < len(msg) {
		matchedKeyLen := matchSensitiveQueryKey(lower, i, sensitiveKeys)
		if matchedKeyLen == 0 {
			b.WriteByte(msg[i])
			i++

			continue
		}

		// Copy key including '=' and replace value up to the next delimiter.
		b.WriteString(msg[i : i+matchedKeyLen])
		b.WriteString(redactedPlaceholder)
		i += matchedKeyLen
		if strings.HasPrefix(msg[i:], redactedPlaceholder) {
			i += len(redactedPlaceholder)

			continue
		}
		for i < len(msg) && !isQueryValueDelimiter(msg[i]) {
			i++
		}
	}

	return b.String()
}

func matchSensitiveQueryKey(lower string, idx int, keys []string) int {
	if idx > 0 && lower[idx-1] != '?' && lower[idx-1] != '&' {
		return 0
	}

	for _, key := range keys {
		if strings.HasPrefix(lower[idx:], key) {
			return len(key)
		}
	}

	return 0
}

func isQueryValueDelimiter(ch byte) bool {
	switch ch {
	case '&', '#', ' ', '\t', '\n', '\r', '"', '\'', ')', ']', '>', ',', ';':
		return true
	default:
		return false
	}
}

func (s *Scanner) recordFailedScanLog(
	ctx context.Context,
	task codescantaskv1.CodeScanTaskEvent,
	now time.Time,
	errMsg string,
) {
	errCopy := redactSensitiveQueryParams(errMsg)
	vcsProvider, err := mapVCSProvider(task.VCSProvider)
	if err != nil {
		vcsProvider = gcpspanner.VCSProviderGitHub
	}
	scanLog := gcpspanner.CodeSubscriptionScanLog{
		ID:              uuid.NewString(),
		VCSProvider:     vcsProvider,
		VCSRepositoryID: task.VCSRepositoryID,
		CommitSHA:       task.CommitSHA,
		Branch:          task.Branch,
		ScanStatus:      gcpspanner.ScanStatusFailed,
		FilesScanned:    0,
		DirectivesFound: 0,
		ErrorMessage:    &errCopy,
		ScannedAt:       now,
	}

	if logErr := s.spannerSyncer.InsertCodeSubscriptionScanLog(ctx, scanLog); logErr != nil {
		slog.ErrorContext(ctx, "failed to insert failed scan log", "error", logErr)
	}
}

func (s *Scanner) scanTarballStream(
	ctx context.Context,
	archiveStream io.Reader,
) (
	map[string][]gcpspanner.SubscriptionOccurrence,
	map[string]map[gcpspanner.SubscriptionTrigger]struct{},
	int64,
	error,
) {
	gzr, err := gzip.NewReader(archiveStream)
	if err != nil {
		return nil, nil, 0, fmt.Errorf("failed to initialize gzip reader: %w", err)
	}
	defer func() {
		_ = gzr.Close()
	}()

	tr := tar.NewReader(gzr)
	occurrencesByQuery := make(map[string][]gcpspanner.SubscriptionOccurrence)
	triggersByQuery := make(map[string]map[gcpspanner.SubscriptionTrigger]struct{})
	var filesScanned int64
	var totalBytesScanned int64

	for {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return nil, nil, 0, ctxErr
		}

		header, tarErr := tr.Next()
		if errors.Is(tarErr, io.EOF) {
			break
		}
		if tarErr != nil {
			return nil, nil, 0, fmt.Errorf("failed to read tar entry: %w", tarErr)
		}

		if header.Typeflag != tar.TypeReg {
			continue
		}

		cleanPath := stripTarRootPrefix(header.Name)
		if cleanPath == "" {
			continue
		}

		if !codescan.IsSupportedWebExtension(filepath.Ext(cleanPath)) {
			continue
		}

		if filesScanned >= MaxScannedFiles {
			slog.WarnContext(ctx, "reached maximum scanned files limit, terminating archive scan",
				"max_files", MaxScannedFiles)

			break
		}

		if totalBytesScanned+header.Size > MaxScanTotalBytes {
			slog.WarnContext(ctx, "reached maximum scan bytes limit, terminating archive scan",
				"total_bytes", totalBytesScanned, "max_bytes", MaxScanTotalBytes)

			break
		}

		if header.Size > MaxBlobSizeBytes {
			slog.WarnContext(ctx, "skipping large file in archive", "path", cleanPath, "size", header.Size)

			continue
		}

		totalBytesScanned += header.Size

		limitReader := io.LimitReader(tr, MaxBlobSizeBytes+1)
		directives, parseErr := codescan.ParseReader(
			limitReader,
			cleanPath,
			codescan.SubscriptionTriggerFeatureBaselinePromoteToWidely,
		)
		if parseErr != nil {
			slog.WarnContext(ctx, "failed to parse directives from file", "path", cleanPath, "error", parseErr)

			continue
		}

		filesScanned++
		for _, d := range directives {
			queryKey := strings.ToLower(strings.TrimSpace(d.TargetQuery))
			if _, exists := triggersByQuery[queryKey]; !exists {
				triggersByQuery[queryKey] = make(map[gcpspanner.SubscriptionTrigger]struct{})
			}
			spannerTrigger := gcpspanner.SubscriptionTrigger(d.Trigger)
			triggersByQuery[queryKey][spannerTrigger] = struct{}{}

			occurrencesByQuery[queryKey] = append(occurrencesByQuery[queryKey], gcpspanner.SubscriptionOccurrence{
				FilePath:       d.FilePath,
				LineNumber:     int64(d.LineNumber),
				CommentSnippet: d.RawSnippet,
			})
		}
	}

	return occurrencesByQuery, triggersByQuery, filesScanned, nil
}

func (s *Scanner) buildSubscriptions(
	task codescantaskv1.CodeScanTaskEvent,
	vcsProvider gcpspanner.VCSProvider,
	occurrencesByQuery map[string][]gcpspanner.SubscriptionOccurrence,
	triggersByQuery map[string]map[gcpspanner.SubscriptionTrigger]struct{},
) ([]gcpspanner.CodeSubscriptionInput, gcpspanner.ScanStatus) {
	scanStatus := gcpspanner.ScanStatusSuccess
	subscriptions := make([]gcpspanner.CodeSubscriptionInput, 0, len(occurrencesByQuery))

	for queryKey, occurrences := range occurrencesByQuery {
		if len(subscriptions) >= MaxSubscriptionsPerRepo {
			scanStatus = gcpspanner.ScanStatusTruncated

			break
		}

		triggersMap := triggersByQuery[queryKey]
		triggers := make([]gcpspanner.SubscriptionTrigger, 0, len(triggersMap))
		for t := range triggersMap {
			triggers = append(triggers, t)
		}
		slices.Sort(triggers)

		subscriptions = append(subscriptions, gcpspanner.CodeSubscriptionInput{
			VCSProvider:        vcsProvider,
			VCSInstallationID:  task.VCSInstallationID,
			VCSRepositoryID:    task.VCSRepositoryID,
			RepositoryFullName: task.RepositoryFullName,
			TargetQuery:        queryKey,
			Triggers:           triggers,
			Occurrences:        occurrences,
		})
	}

	return subscriptions, scanStatus
}

// ProcessTask handles streaming tarball scanning and Spanner subscription synchronization.
func (s *Scanner) ProcessTask(ctx context.Context, task codescantaskv1.CodeScanTaskEvent) error {
	now := time.Now().UTC()

	if task.CommitSHA == DeletedBranchSHA {
		slog.InfoContext(ctx, "skipping deleted branch commit", "repo", task.RepositoryFullName)

		return nil
	}
	if !task.IsDefaultBranch {
		slog.InfoContext(ctx, "skipping non-default branch commit", "repo", task.RepositoryFullName, "branch", task.Branch)

		return nil
	}

	vcsProvider, provErr := mapVCSProvider(task.VCSProvider)
	if provErr != nil {
		s.recordFailedScanLog(ctx, task, now, fmt.Sprintf("invalid vcs provider: %v", provErr))

		return fmt.Errorf("invalid vcs provider: %w", provErr)
	}

	// Spanner writes below keep using ctx, so a scan that times out still records its failure.
	scanCtx, cancelScan := context.WithTimeout(ctx, s.scanTimeout)
	defer cancelScan()

	var token string
	if s.tokenProvider != nil && task.VCSInstallationID != "" {
		t, err := s.tokenProvider.GetInstallationToken(scanCtx, task.VCSInstallationID)
		if err != nil {
			s.recordFailedScanLog(ctx, task, now, fmt.Sprintf("failed to get installation token: %v", err))
			if gh.IsPermanentClientError(err) {
				slog.WarnContext(ctx, "client error getting installation token, skipping retry",
					"error", err, "installation_id", task.VCSInstallationID)

				return fmt.Errorf("client error getting installation token: %w", err)
			}

			slog.ErrorContext(ctx, "failed to get installation token", "error", err, "installation_id", task.VCSInstallationID)

			return fmt.Errorf("%w: failed to get installation token: %w", event.ErrTransientFailure, err)
		}
		token = t
	}

	owner, repo := splitOwnerRepo(task.RepositoryFullName)
	fetcher := s.clientFactory(token)
	ref := task.CommitSHA
	if ref == "" {
		ref = task.Branch
	}
	archiveStream, err := fetcher.DownloadTarball(scanCtx, owner, repo, ref)
	if err != nil {
		redactedErrMsg := redactSensitiveQueryParams(err.Error())
		s.recordFailedScanLog(ctx, task, now, fmt.Sprintf("failed to download tarball: %s", redactedErrMsg))
		if gh.IsPermanentClientError(err) {
			slog.WarnContext(ctx, "client error downloading tarball, skipping retry",
				"error", redactedErrMsg, "repo", task.RepositoryFullName)

			return fmt.Errorf("client error downloading tarball: %w", err)
		}

		slog.ErrorContext(ctx, "failed to download tarball",
			"error", redactedErrMsg, "repo", task.RepositoryFullName)

		return fmt.Errorf("%w: failed to download tarball: %w", event.ErrTransientFailure, err)
	}
	defer func() {
		_ = archiveStream.Close()
	}()

	occurrencesByQuery, triggersByQuery, filesScanned, scanErr := s.scanTarballStream(scanCtx, archiveStream)
	if scanErr != nil {
		slog.ErrorContext(ctx, "failed to scan repository tarball", "error", scanErr, "repo", task.RepositoryFullName)
		s.recordFailedScanLog(ctx, task, now, fmt.Sprintf("failed to scan tarball: %v", scanErr))

		return scanErr
	}

	subscriptions, scanStatus := s.buildSubscriptions(task, vcsProvider, occurrencesByQuery, triggersByQuery)

	var directivesFound int64
	for _, sub := range subscriptions {
		directivesFound += int64(len(sub.Occurrences))
	}

	if syncErr := s.spannerSyncer.SynchronizeRepositoryCodeSubscriptions(
		ctx, vcsProvider, task.VCSRepositoryID, subscriptions); syncErr != nil {
		slog.ErrorContext(ctx, "failed to synchronize code subscriptions", "error", syncErr, "repo", task.RepositoryFullName)
		s.recordFailedScanLog(ctx, task, now, fmt.Sprintf("spanner sync error: %v", syncErr))

		return fmt.Errorf("%w: failed to sync code subscriptions: %w", event.ErrTransientFailure, syncErr)
	}

	scanLog := gcpspanner.CodeSubscriptionScanLog{
		ID:              uuid.NewString(),
		VCSProvider:     vcsProvider,
		VCSRepositoryID: task.VCSRepositoryID,
		CommitSHA:       task.CommitSHA,
		Branch:          task.Branch,
		ScanStatus:      scanStatus,
		FilesScanned:    filesScanned,
		DirectivesFound: directivesFound,
		ErrorMessage:    nil,
		ScannedAt:       now,
	}

	if logErr := s.spannerSyncer.InsertCodeSubscriptionScanLog(ctx, scanLog); logErr != nil {
		slog.ErrorContext(ctx, "failed to insert scan log", "error", logErr, "repo", task.RepositoryFullName)
	}

	slog.InfoContext(ctx, "successfully scanned repository",
		"repo", task.RepositoryFullName,
		"files_scanned", filesScanned,
		"subscriptions_synced", len(subscriptions),
		"directives_found", directivesFound,
		"status", scanStatus)

	return nil
}
