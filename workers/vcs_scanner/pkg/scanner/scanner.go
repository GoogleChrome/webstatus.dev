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
	"net"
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
	MaxBlobSizeBytes              int64 = 1024 * 1024       // 1MB per file
	MaxScanTotalBytes             int64 = 100 * 1024 * 1024 // 100MB aggregate web-file scan limit
	MaxDecompressedArchiveBytes   int64 = 512 * 1024 * 1024 // 512MB total decompressed archive stream cap
	MaxScannedFiles               int64 = 10_000            // Maximum files to scan per tarball
	MaxSubscriptionsPerRepo       int   = 500
	MaxOccurrencesPerSubscription int   = 100
	DeletedBranchSHA                    = "0000000000000000000000000000000000000000"

	truncationReasonMaxFiles             = "max_files"
	truncationReasonMaxBytes             = "max_bytes"
	truncationReasonMaxDecompressedBytes = "max_decompressed_bytes"
	truncationReasonMaxSubscriptions     = "max_subscriptions"
	truncationReasonMaxOccurrences       = "max_occurrences"
)

var errDecompressedArchiveLimitExceeded = errors.New("decompressed archive size limit exceeded")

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
	SynchronizeRepositoryCodeSubscriptionsAdditive(
		ctx context.Context,
		provider gcpspanner.VCSProvider,
		repoID string,
		subs []gcpspanner.CodeSubscriptionInput,
	) error
	InsertCodeSubscriptionScanLog(ctx context.Context, scanLog gcpspanner.CodeSubscriptionScanLog) error
}

type Scanner struct {
	tokenProvider               TokenProvider
	clientFactory               ClientFactory
	spannerSyncer               SpannerSyncer
	scanTimeout                 time.Duration
	maxBlobSizeBytes            int64
	maxScanTotalBytes           int64
	maxDecompressedArchiveBytes int64
	maxScannedFiles             int64
	maxSubscriptionsPerRepo     int
	maxOccurrencesPerSub        int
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
		tokenProvider:               tokenProvider,
		clientFactory:               clientFactory,
		spannerSyncer:               spannerSyncer,
		scanTimeout:                 defaultScanTimeout,
		maxBlobSizeBytes:            MaxBlobSizeBytes,
		maxScanTotalBytes:           MaxScanTotalBytes,
		maxDecompressedArchiveBytes: MaxDecompressedArchiveBytes,
		maxScannedFiles:             MaxScannedFiles,
		maxSubscriptionsPerRepo:     MaxSubscriptionsPerRepo,
		maxOccurrencesPerSub:        MaxOccurrencesPerSubscription,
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

type decompressedByteLimitReader struct {
	r         io.Reader
	remaining int64
	exceeded  bool
}

func (l *decompressedByteLimitReader) Read(p []byte) (int, error) {
	if l.remaining <= 0 {
		l.exceeded = true

		return 0, errDecompressedArchiveLimitExceeded
	}
	if int64(len(p)) > l.remaining {
		p = p[:l.remaining]
	}
	n, err := l.r.Read(p)
	l.remaining -= int64(n)

	return n, err
}

type tarballScanResult struct {
	occurrencesByQuery map[string][]gcpspanner.SubscriptionOccurrence
	triggersByQuery    map[string]map[gcpspanner.SubscriptionTrigger]struct{}
	filesScanned       int64
	truncated          bool
	incompleteRepoScan bool
	truncationReason   string
}

type subscriptionBuildResult struct {
	subscriptions    []gcpspanner.CodeSubscriptionInput
	scanStatus       gcpspanner.ScanStatus
	useAdditiveSync  bool
	truncationReason string
}

func (s *Scanner) scanTarballStream(
	ctx context.Context,
	repoFullName string,
	archiveStream io.Reader,
) (tarballScanResult, error) {
	result := tarballScanResult{
		occurrencesByQuery: make(map[string][]gcpspanner.SubscriptionOccurrence),
		triggersByQuery:    make(map[string]map[gcpspanner.SubscriptionTrigger]struct{}),
		filesScanned:       0,
		truncated:          false,
		incompleteRepoScan: false,
		truncationReason:   "",
	}

	gzr, err := gzip.NewReader(archiveStream)
	if err != nil {
		return result, fmt.Errorf("failed to initialize gzip reader: %w", err)
	}
	defer func() {
		_ = gzr.Close()
	}()

	decompressedReader := &decompressedByteLimitReader{
		r:         gzr,
		remaining: s.maxDecompressedArchiveBytes,
		exceeded:  false,
	}
	tr := tar.NewReader(decompressedReader)
	var totalBytesScanned int64
	cappedOccurrenceQueries := make(map[string]bool)

	for {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return result, ctxErr
		}

		header, tarErr := tr.Next()
		if errors.Is(tarErr, io.EOF) {
			// Drain trailing tar zero-blocks so gzip.Reader verifies the CRC32/ISIZE trailer.
			if _, drainErr := io.Copy(io.Discard, decompressedReader); drainErr != nil &&
				!errors.Is(drainErr, errDecompressedArchiveLimitExceeded) && !decompressedReader.exceeded {
				return result, fmt.Errorf("failed to verify gzip archive trailer: %w", drainErr)
			}

			break
		}
		if errors.Is(tarErr, errDecompressedArchiveLimitExceeded) || decompressedReader.exceeded {
			slog.WarnContext(ctx, "reached maximum decompressed archive bytes limit, terminating archive scan",
				"repo", repoFullName, "max_decompressed_bytes", s.maxDecompressedArchiveBytes)
			result.truncated = true
			result.incompleteRepoScan = true
			result.truncationReason = truncationReasonMaxDecompressedBytes

			break
		}
		if tarErr != nil {
			return result, fmt.Errorf("failed to read tar entry: %w", tarErr)
		}

		stop, reason := s.processTarEntry(
			ctx, repoFullName, header, tr, decompressedReader, &totalBytesScanned, cappedOccurrenceQueries, &result,
		)
		if stop {
			result.truncated = true
			result.incompleteRepoScan = true
			result.truncationReason = reason

			break
		}
	}

	return result, nil
}

func (s *Scanner) processTarEntry(
	ctx context.Context,
	repoFullName string,
	header *tar.Header,
	tr *tar.Reader,
	decompressedReader *decompressedByteLimitReader,
	totalBytesScanned *int64,
	cappedOccurrenceQueries map[string]bool,
	result *tarballScanResult,
) (bool, string) {
	if header.Typeflag != tar.TypeReg {
		return false, ""
	}

	cleanPath := stripTarRootPrefix(header.Name)
	if cleanPath == "" || !codescan.IsSupportedWebExtension(filepath.Ext(cleanPath)) {
		return false, ""
	}

	if header.Size > s.maxBlobSizeBytes {
		slog.WarnContext(ctx, "skipping large file in archive",
			"repo", repoFullName, "path", cleanPath, "size", header.Size)

		return false, ""
	}

	if result.filesScanned >= s.maxScannedFiles {
		slog.WarnContext(ctx, "reached maximum scanned files limit, terminating archive scan",
			"repo", repoFullName, "max_files", s.maxScannedFiles)

		return true, truncationReasonMaxFiles
	}

	if *totalBytesScanned+header.Size > s.maxScanTotalBytes {
		slog.WarnContext(ctx, "reached maximum scan bytes limit, terminating archive scan",
			"repo", repoFullName, "total_bytes", *totalBytesScanned, "max_bytes", s.maxScanTotalBytes)

		return true, truncationReasonMaxBytes
	}

	*totalBytesScanned += header.Size

	limitReader := io.LimitReader(tr, s.maxBlobSizeBytes+1)
	directives, parseErr := codescan.ParseReader(
		limitReader,
		cleanPath,
		codescan.SubscriptionTriggerFeatureBaselinePromoteToWidely,
	)
	if parseErr != nil {
		if errors.Is(parseErr, errDecompressedArchiveLimitExceeded) || decompressedReader.exceeded {
			slog.WarnContext(ctx, "reached maximum decompressed archive bytes limit while parsing file",
				"repo", repoFullName, "path", cleanPath, "max_decompressed_bytes", s.maxDecompressedArchiveBytes)

			return true, truncationReasonMaxDecompressedBytes
		}
		slog.WarnContext(ctx, "failed to parse directives from file",
			"repo", repoFullName, "path", cleanPath, "error", parseErr)

		return false, ""
	}

	result.filesScanned++
	s.recordDirectives(ctx, repoFullName, directives, cappedOccurrenceQueries, result)

	return false, ""
}

func (s *Scanner) recordDirectives(
	ctx context.Context,
	repoFullName string,
	directives []codescan.Directive,
	cappedOccurrenceQueries map[string]bool,
	result *tarballScanResult,
) {
	for _, d := range directives {
		queryKey := strings.ToLower(strings.TrimSpace(d.TargetQuery))
		if _, exists := result.triggersByQuery[queryKey]; !exists {
			result.triggersByQuery[queryKey] = make(map[gcpspanner.SubscriptionTrigger]struct{})
		}
		spannerTrigger := gcpspanner.SubscriptionTrigger(d.Trigger)
		result.triggersByQuery[queryKey][spannerTrigger] = struct{}{}

		if len(result.occurrencesByQuery[queryKey]) >= s.maxOccurrencesPerSub {
			if !cappedOccurrenceQueries[queryKey] {
				cappedOccurrenceQueries[queryKey] = true
				slog.WarnContext(ctx, "reached maximum occurrences per subscription limit",
					"repo", repoFullName, "query", queryKey, "max_occurrences", s.maxOccurrencesPerSub)
			}
			if !result.truncated {
				result.truncated = true
				result.truncationReason = truncationReasonMaxOccurrences
			}

			continue
		}

		result.occurrencesByQuery[queryKey] = append(result.occurrencesByQuery[queryKey],
			gcpspanner.SubscriptionOccurrence{
				FilePath:       d.FilePath,
				LineNumber:     int64(d.LineNumber),
				CommentSnippet: d.RawSnippet,
			})
	}
}

func (s *Scanner) buildSubscriptions(
	task codescantaskv1.CodeScanTaskEvent,
	vcsProvider gcpspanner.VCSProvider,
	scanRes tarballScanResult,
) subscriptionBuildResult {
	scanStatus := gcpspanner.ScanStatusSuccess
	useAdditiveSync := scanRes.incompleteRepoScan
	truncationReason := scanRes.truncationReason
	if scanRes.truncated {
		scanStatus = gcpspanner.ScanStatusTruncated
	}

	queryKeys := make([]string, 0, len(scanRes.occurrencesByQuery))
	for queryKey := range scanRes.occurrencesByQuery {
		queryKeys = append(queryKeys, queryKey)
	}
	slices.Sort(queryKeys)

	capLen := min(len(queryKeys), s.maxSubscriptionsPerRepo)
	subscriptions := make([]gcpspanner.CodeSubscriptionInput, 0, capLen)

	for _, queryKey := range queryKeys {
		if len(subscriptions) >= s.maxSubscriptionsPerRepo {
			scanStatus = gcpspanner.ScanStatusTruncated
			useAdditiveSync = true
			if truncationReason == "" || truncationReason == truncationReasonMaxOccurrences {
				truncationReason = truncationReasonMaxSubscriptions
			}

			break
		}

		triggersMap := scanRes.triggersByQuery[queryKey]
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
			Occurrences:        scanRes.occurrencesByQuery[queryKey],
		})
	}

	return subscriptionBuildResult{
		subscriptions:    subscriptions,
		scanStatus:       scanStatus,
		useAdditiveSync:  useAdditiveSync,
		truncationReason: truncationReason,
	}
}

// isTransientStreamError classifies tarball streaming failures as transient (retryable via NACK)
// vs. permanent (corrupt archive headers/checksums that will fail identically on retry).
func isTransientStreamError(err error) bool {
	if errors.Is(err, gzip.ErrHeader) || errors.Is(err, gzip.ErrChecksum) || errors.Is(err, tar.ErrHeader) {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) ||
		errors.Is(err, context.Canceled) ||
		errors.Is(err, io.EOF) ||
		errors.Is(err, io.ErrUnexpectedEOF) {
		return true
	}

	var netErr net.Error

	return errors.As(err, &netErr)
}

func (s *Scanner) syncSubscriptions(
	ctx context.Context,
	vcsProvider gcpspanner.VCSProvider,
	repoID string,
	subscriptions []gcpspanner.CodeSubscriptionInput,
	useAdditiveSync bool,
) error {
	if useAdditiveSync {
		return s.spannerSyncer.SynchronizeRepositoryCodeSubscriptionsAdditive(
			ctx, vcsProvider, repoID, subscriptions,
		)
	}

	return s.spannerSyncer.SynchronizeRepositoryCodeSubscriptions(
		ctx, vcsProvider, repoID, subscriptions,
	)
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

	scanRes, scanErr := s.scanTarballStream(scanCtx, task.RepositoryFullName, archiveStream)
	if scanErr != nil {
		slog.ErrorContext(ctx, "failed to scan repository tarball", "error", scanErr, "repo", task.RepositoryFullName)
		s.recordFailedScanLog(ctx, task, now, fmt.Sprintf("failed to scan tarball: %v", scanErr))
		if isTransientStreamError(scanErr) {
			return fmt.Errorf("%w: failed to scan tarball: %w", event.ErrTransientFailure, scanErr)
		}

		return scanErr
	}

	buildRes := s.buildSubscriptions(task, vcsProvider, scanRes)

	var directivesFound int64
	for _, sub := range buildRes.subscriptions {
		directivesFound += int64(len(sub.Occurrences))
	}

	if syncErr := s.syncSubscriptions(
		ctx, vcsProvider, task.VCSRepositoryID, buildRes.subscriptions, buildRes.useAdditiveSync,
	); syncErr != nil {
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
		ScanStatus:      buildRes.scanStatus,
		FilesScanned:    scanRes.filesScanned,
		DirectivesFound: directivesFound,
		ErrorMessage:    nil,
		ScannedAt:       now,
	}

	if logErr := s.spannerSyncer.InsertCodeSubscriptionScanLog(ctx, scanLog); logErr != nil {
		slog.ErrorContext(ctx, "failed to insert scan log", "error", logErr, "repo", task.RepositoryFullName)
	}

	slog.InfoContext(ctx, "successfully scanned repository",
		"repo", task.RepositoryFullName,
		"files_scanned", scanRes.filesScanned,
		"subscriptions_synced", len(buildRes.subscriptions),
		"directives_found", directivesFound,
		"status", buildRes.scanStatus,
		"truncation_reason", buildRes.truncationReason)

	return nil
}
