// Copyright 2025 Google LLC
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

package workertypes

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	v1 "github.com/GoogleChrome/webstatus.dev/lib/blobtypes/featurelistdiff/v1"
	"github.com/GoogleChrome/webstatus.dev/lib/gen/openapi/backend"
)

var (
	ErrUnknownSummaryVersion    = errors.New("unknown summary version")
	ErrFailedToSerializeSummary = errors.New("failed to serialize summary")
	ErrLatestEventNotFound      = errors.New("latest event not found")
)

const (
	// VersionEventSummaryV1 defines the schema version for v1 of the EventSummary.
	VersionEventSummaryV1 = "v1"
	// MaxHighlights caps the number of detailed items stored in Spanner (The full highlights are stored in GCS).
	// Spanner's 10MB limit can easily accommodate this.
	// Calculation details:
	// A typical highlight contains:
	// - Feature info (ID, Name): ~50-80 bytes
	// - 2 DocLinks (URL, Title, Slug): ~250 bytes
	// - Changes metadata: ~50 bytes
	// - JSON structure overhead: ~50 bytes
	// Total ≈ 450-500 bytes.
	// 10,000 highlights * 500 bytes = 5MB, which is 50% of the 10MB column limit.
	MaxHighlights = 10000
)

type SavedSearchState struct {
	StateBlobPath *string
}

type SavedSearchStateUpdateRequest struct {
	StateBlobPath *string

	UpdateMask []SavedSearchStateUpdateRequestUpdateMask
}

type SavedSearchStateUpdateRequestUpdateMask string

const (
	SavedSearchStateUpdateRequestStateBlobPath SavedSearchStateUpdateRequestUpdateMask = "state_blob_path"
)

// NotificationEventRequest encapsulates the data needed to insert a row into the Events table.
type NotificationEventRequest struct {
	EventID      string
	SearchID     string
	SnapshotType string
	Reasons      []string
	DiffBlobPath string
	Summary      EventSummary
	NewStatePath string
	WorkerID     string
}

// SummaryCategories defines the specific counts for different change types.
type SummaryCategories struct {
	QueryChanged    int `json:"query_changed,omitzero"`
	Added           int `json:"added,omitzero"`
	Removed         int `json:"removed,omitzero"`
	Deleted         int `json:"deleted,omitzero"`
	Moved           int `json:"moved,omitzero"`
	Split           int `json:"split,omitzero"`
	Updated         int `json:"updated,omitzero"`
	UpdatedImpl     int `json:"updated_impl,omitzero"`
	UpdatedRename   int `json:"updated_rename,omitzero"`
	UpdatedBaseline int `json:"updated_baseline,omitzero"`
}

// SummaryQueryErrorCode defines the error codes for query errors in the summary.
type SummaryQueryErrorCode string

const (
	SummaryQueryErrorCodeFeatureNotFound          SummaryQueryErrorCode = "feature_not_found"
	SummaryQueryErrorCodeInvalidQuery             SummaryQueryErrorCode = "invalid_query"
	SummaryQueryErrorCodeSavedSearchNotFound      SummaryQueryErrorCode = "saved_search_not_found"
	SummaryQueryErrorCodeHotlistNotFound          SummaryQueryErrorCode = "hotlist_not_found"
	SummaryQueryErrorCodeSavedSearchCycleDetected SummaryQueryErrorCode = "saved_search_cycle_detected"
	SummaryQueryErrorCodeMaxDepthExceeded         SummaryQueryErrorCode = "saved_search_max_depth_exceeded"
	SummaryQueryErrorCodeQueryGrammar             SummaryQueryErrorCode = "query_grammar_invalid"
	SummaryQueryErrorCodeUnknown                  SummaryQueryErrorCode = "unknown"
)

func (c SummaryQueryErrorCode) Message() string {
	switch c {
	case SummaryQueryErrorCodeFeatureNotFound:
		return "Feature not found"
	case SummaryQueryErrorCodeInvalidQuery:
		return "Invalid query"
	case SummaryQueryErrorCodeSavedSearchNotFound:
		return "Saved search not found"
	case SummaryQueryErrorCodeHotlistNotFound:
		return "Hotlist not found"
	case SummaryQueryErrorCodeSavedSearchCycleDetected:
		return "Saved search cycle detected"
	case SummaryQueryErrorCodeMaxDepthExceeded:
		return "Saved search max depth exceeded"
	case SummaryQueryErrorCodeQueryGrammar:
		return "Invalid query grammar"
	case SummaryQueryErrorCodeUnknown:
		fallthrough
	default:
		return "Unknown query error"
	}
}

type SnapshotOrigin string

const (
	OriginUnknown          SnapshotOrigin = "UNKNOWN"
	OriginLive             SnapshotOrigin = "LIVE"
	OriginFallbackPrevious SnapshotOrigin = "FALLBACK_PREVIOUS"
)

func (o SnapshotOrigin) Normalize() SnapshotOrigin {
	if o == "" {
		return OriginUnknown
	}

	return o
}

// SummaryQueryError contains the error code for a query error.
// We only include the Code (and drop the Message) to allow the specific
// renderer (email, Slack, etc.) to decide how to render the error.
type SummaryQueryError struct {
	Code SummaryQueryErrorCode `json:"code"`
}

// FetchFeaturesResult contains the result of FetchFeatures.
type FetchFeaturesResult struct {
	Features  []backend.Feature
	UserError *UserError
}

// UserError contains expected user-facing errors.
type UserError struct {
	QueryErrors []SummaryQueryError
}

// EventSummary matches the JSON structure stored in the database 'Summary' column.
type EventSummary struct {
	SchemaVersion       string              `json:"schemaVersion"`
	Text                string              `json:"text"`
	Categories          SummaryCategories   `json:"categories,omitzero"`
	Truncated           bool                `json:"truncated"`
	SnapshotOrigin      SnapshotOrigin      `json:"snapshotOrigin,omitempty"`
	QueryErrors         []SummaryQueryError `json:"queryErrors,omitempty"`
	ResolvedQueryErrors []SummaryQueryError `json:"resolvedQueryErrors,omitempty"`
	Highlights          []SummaryHighlight  `json:"highlights"`
}

// Categorize filters and categorizes the summary highlights against the provided triggers.
// It returns a BaseSummaryVisitor containing the categorized summary and any processing errors.
func (s *EventSummary) Categorize(triggers []JobTrigger) (*BaseSummaryVisitor, error) {
	base := newBaseSummaryVisitor(triggers, nil)
	if err := base.VisitV1(*s); err != nil {
		return nil, err
	}

	return base, nil
}

// Accept filters highlights against triggers and executes double-dispatch via BaseSummaryVisitor.
func (s *EventSummary) Accept(v CategorizedSummaryVisitor, triggers []JobTrigger) error {
	base := newBaseSummaryVisitor(triggers, v)

	return base.VisitV1(*s)
}

// ExtractUniqueFeatureIDs returns deduplicated feature IDs for highlights matching the given triggers.
func (s *EventSummary) ExtractUniqueFeatureIDs(triggers []JobTrigger) []string {
	filtered := FilterHighlights(s.Highlights, triggers)
	if len(filtered) == 0 {
		return nil
	}
	idMap := make(map[string]struct{}, len(filtered))
	ids := make([]string, 0, len(filtered))
	for _, h := range filtered {
		if _, exists := idMap[h.FeatureID]; !exists {
			idMap[h.FeatureID] = struct{}{}
			ids = append(ids, h.FeatureID)
		}
	}

	return slices.Clip(ids)
}

// AddHighlight adds a highlight to the summary.
func (s *EventSummary) AddHighlight(h SummaryHighlight) {
	s.Highlights = append(s.Highlights, h)
}

// SetQueryErrors sets the active query errors on the summary.
func (s *EventSummary) SetQueryErrors(errs []SummaryQueryError) {
	s.QueryErrors = errs
}

// SetResolvedQueryErrors sets the resolved query errors on the summary.
func (s *EventSummary) SetResolvedQueryErrors(errs []SummaryQueryError) {
	s.ResolvedQueryErrors = errs
}

func NewEmptySummaryCategories() SummaryCategories {
	return SummaryCategories{
		Updated:         0,
		Added:           0,
		Removed:         0,
		Moved:           0,
		Split:           0,
		Deleted:         0,
		UpdatedBaseline: 0,
		QueryChanged:    0,
		UpdatedImpl:     0,
		UpdatedRename:   0,
	}
}

func NewEmptyEventSummary() EventSummary {
	return EventSummary{
		SchemaVersion:       VersionEventSummaryV1,
		Text:                "",
		Categories:          NewEmptySummaryCategories(),
		Truncated:           false,
		SnapshotOrigin:      OriginUnknown,
		QueryErrors:         nil,
		ResolvedQueryErrors: nil,
		Highlights:          nil,
	}
}

func (h SummaryHighlight) MatchesTrigger(t JobTrigger) bool {
	switch t {
	case FeaturePromotedToNewly:
		return h.BaselineChange != nil &&
			h.BaselineChange.To.Status == BaselineStatusNewly &&
			h.BaselineChange.From.Status != BaselineStatusWidely
	case FeaturePromotedToWidely:
		return h.BaselineChange != nil && h.BaselineChange.To.Status == BaselineStatusWidely
	case FeatureRegressedToLimited:
		return h.BaselineChange != nil && h.BaselineChange.To.Status == BaselineStatusLimited
	case BrowserImplementationAnyComplete:
		for _, change := range h.BrowserChanges {
			if change == nil {
				continue
			}
			if change.To.Status == BrowserStatusAvailable {
				return true
			}
		}
	}

	return false
}

// Change represents a value transition from Old to New.
type Change[T any] struct {
	From T `json:"from"`
	To   T `json:"to"`
}

type QueryMatchStatus string

const (
	QueryMatchMatch   QueryMatchStatus = "match"
	QueryMatchNoMatch QueryMatchStatus = "no_match"
)

type FeatureRef struct {
	ID         string           `json:"id"`
	Name       string           `json:"name"`
	QueryMatch QueryMatchStatus `json:"query_match,omitzero"`
}

type DocLink struct {
	URL   string  `json:"url"`
	Title *string `json:"title,omitempty"`
	Slug  *string `json:"slug,omitempty"`
}

type Docs struct {
	MDNDocs []DocLink `json:"mdn_docs,omitempty"`
}

type BaselineStatus string

const (
	BaselineStatusLimited BaselineStatus = "limited"
	BaselineStatusNewly   BaselineStatus = "newly"
	BaselineStatusWidely  BaselineStatus = "widely"
	BaselineStatusUnknown BaselineStatus = "unknown"
)

type BaselineValue struct {
	Status   BaselineStatus `json:"status"`
	LowDate  *time.Time     `json:"low_date,omitempty"`
	HighDate *time.Time     `json:"high_date,omitempty"`
}

type BrowserStatus string

const (
	BrowserStatusAvailable   BrowserStatus = "available"
	BrowserStatusUnavailable BrowserStatus = "unavailable"
	BrowserStatusUnknown     BrowserStatus = ""
)

type BrowserValue struct {
	Status  BrowserStatus `json:"status"`
	Version *string       `json:"version,omitempty"`
	Date    *time.Time    `json:"date,omitempty"`
}

type BrowserName string

const (
	BrowserChrome         BrowserName = "chrome"
	BrowserChromeAndroid  BrowserName = "chrome_android"
	BrowserEdge           BrowserName = "edge"
	BrowserFirefox        BrowserName = "firefox"
	BrowserFirefoxAndroid BrowserName = "firefox_android"
	BrowserSafari         BrowserName = "safari"
	BrowserSafariIos      BrowserName = "safari_ios"
)

type SummaryHighlightType string

const (
	SummaryHighlightTypeAdded   SummaryHighlightType = "Added"
	SummaryHighlightTypeRemoved SummaryHighlightType = "Removed"
	SummaryHighlightTypeChanged SummaryHighlightType = "Changed"
	SummaryHighlightTypeMoved   SummaryHighlightType = "Moved"
	SummaryHighlightTypeSplit   SummaryHighlightType = "Split"
	SummaryHighlightTypeDeleted SummaryHighlightType = "Deleted"
)

type SplitChange struct {
	From FeatureRef   `json:"from"`
	To   []FeatureRef `json:"to"`
}

type SummaryHighlight struct {
	Type        SummaryHighlightType `json:"type"`
	FeatureID   string               `json:"feature_id"`
	FeatureName string               `json:"feature_name"`
	Docs        *Docs                `json:"docs,omitempty"`

	// Strongly typed change fields to support i18n and avoid interface{}
	NameChange     *Change[string]                       `json:"name_change,omitempty"`
	BaselineChange *Change[BaselineValue]                `json:"baseline_change,omitempty"`
	BrowserChanges map[BrowserName]*Change[BrowserValue] `json:"browser_changes,omitempty"`

	// Moved details feature rename/location changes. May be nil if the highlight
	// type is not SummaryHighlightTypeMoved or if unmarshaled from historical/partial event payloads.
	Moved *Change[FeatureRef] `json:"moved,omitempty"`

	// Split details feature split changes into sub-features. May be nil if the highlight
	// type is not SummaryHighlightTypeSplit or if unmarshaled from historical/partial event payloads.
	Split *SplitChange `json:"split,omitempty"`
}

// SummaryVisitor defines the contract for consuming immutable Event Summaries.
// Unlike state blobs which are migrated to the latest schema, summaries are
// historical records that should be rendered as-is. The Visitor pattern forces
// consumers to explicitly handle each schema version (e.g. V1, V2) independently.
type SummaryVisitor interface {
	VisitV1(s EventSummary) error
}

// ParseEventSummary handles the version detection and dispatching logic.
// Consumers (like the Delivery Worker) should use this instead of raw json.Unmarshal.
func ParseEventSummary(data []byte, v SummaryVisitor) error {
	// 1. Peek at version
	var header struct {
		SchemaVersion string `json:"schemaVersion"`
	}
	if err := json.Unmarshal(data, &header); err != nil {
		return fmt.Errorf("invalid summary json: %w", err)
	}

	// 2. Dispatch
	switch header.SchemaVersion {
	case VersionEventSummaryV1:
		var s EventSummary
		if err := json.Unmarshal(data, &s); err != nil {
			return fmt.Errorf("failed to parse v1 summary: %w", err)
		}

		return v.VisitV1(s)
	default:
		return fmt.Errorf("%w: %q", ErrUnknownSummaryVersion, header.SchemaVersion)
	}
}

type FeatureDiffV1SummaryGenerator struct{}

func convertV1QueryErrorsToSummary(errs v1.QueryErrors) []SummaryQueryError {
	if len(errs) == 0 {
		return nil
	}
	result := make([]SummaryQueryError, 0, len(errs))
	for _, e := range errs {
		var code SummaryQueryErrorCode
		switch e.Code {
		case v1.ErrorCodeQueryGrammar:
			code = SummaryQueryErrorCodeQueryGrammar
		case v1.ErrorCodeSavedSearchNotFound:
			code = SummaryQueryErrorCodeSavedSearchNotFound
		case v1.ErrorCodeHotlistNotFound:
			code = SummaryQueryErrorCodeHotlistNotFound
		case v1.ErrorCodeSavedSearchCycleDetected:
			code = SummaryQueryErrorCodeSavedSearchCycleDetected
		case v1.ErrorCodeSavedSearchMaxDepthExceeded:
			code = SummaryQueryErrorCodeMaxDepthExceeded
		case v1.ErrorCodeFeatureNotFound:
			code = SummaryQueryErrorCodeFeatureNotFound
		case v1.ErrorCodeInvalidQuery:
			code = SummaryQueryErrorCodeInvalidQuery
		case v1.ErrorCodeUnknown:
			code = SummaryQueryErrorCodeUnknown
		default:
			code = SummaryQueryErrorCodeUnknown
		}
		result = append(result, SummaryQueryError{Code: code})
	}

	return result
}

// GenerateJSONEventSummaryFromFeatureDiffV1 generates and serializes.
func (g FeatureDiffV1SummaryGenerator) GenerateJSONSummary(
	d v1.FeatureDiff) ([]byte, error) {
	var s EventSummary
	s.SchemaVersion = VersionEventSummaryV1
	s.SnapshotOrigin = SnapshotOrigin(d.SnapshotOrigin).Normalize()

	s.Categories, s.Text = g.calculateCategoriesAndText(d)
	s.Highlights, s.Truncated = g.generateHighlights(d)

	s.QueryErrors = convertV1QueryErrorsToSummary(d.QueryErrors)
	s.ResolvedQueryErrors = convertV1QueryErrorsToSummary(d.ResolvedQueryErrors)

	b, err := json.Marshal(s)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrFailedToSerializeSummary, err)
	}

	return b, nil
}

func pluralize(count int, singular, plural string) string {
	if count == 1 {
		return fmt.Sprintf("1 %s", singular)
	}

	return fmt.Sprintf("%d %s", count, plural)
}

func checkBaseline(change *v1.Change[v1.BaselineState], newlyCount, widelyCount *int) {
	if change != nil && change.To.Status.IsSet {
		switch change.To.Status.Value {
		case v1.Newly:
			if !change.From.Status.IsSet || change.From.Status.Value != v1.Widely {
				*newlyCount++
			}
		case v1.Widely:
			*widelyCount++
		case v1.Limited:
			// Do nothing for now.
		}
	}
}

func buildBaselineDetails(newlyCount, widelyCount int) []string {
	var details []string
	if newlyCount > 0 {
		details = append(details, fmt.Sprintf("%d became Baseline newly available", newlyCount))
	}
	if widelyCount > 0 {
		details = append(details, fmt.Sprintf("%d became Baseline widely available", widelyCount))
	}

	return details
}

func buildCategoryText(base string, details []string) string {
	if len(details) > 0 {
		return fmt.Sprintf("%s (%s)", base, strings.Join(details, ", "))
	}

	return base
}

func generateCategoryDetails(modifications []v1.FeatureModified) []string {
	var newlyCount, widelyCount int
	for _, m := range modifications {
		checkBaseline(m.BaselineChange, &newlyCount, &widelyCount)
	}

	return buildBaselineDetails(newlyCount, widelyCount)
}

func (g FeatureDiffV1SummaryGenerator) calculateCategoriesAndText(d v1.FeatureDiff) (SummaryCategories, string) {
	var c SummaryCategories
	var parts []string

	// 1. Populate Counts (Categories)
	if d.QueryChanged {
		parts = append(parts, "Search criteria updated")
		c.QueryChanged = 1
	}
	if len(d.Added) > 0 {
		// NOTE: We do not currently track Baseline status transitions for "Added" features.
		// Features in the "Added" list simply newly matched the query criteria.
		// We do not diff them against a zero-state because that would falsely report that they
		// "became" newly/widely available, when in reality they just entered the search results.
		// Future iterations could potentially:
		// 1. Inspect the event "trigger" (e.g., if a Baseline sync job triggered this event)
		//    to infer intent, though broad triggers may lack determinism.
		// 2. Pass the previous global state of all features to the differ, enabling us to
		//    calculate true property transitions even if the feature was outside the old query snapshot.
		//    However, we do not currently track the global state of all features for now.
		base := pluralize(len(d.Added), "new feature matched your search", "new features matched your search")
		parts = append(parts, base)
		c.Added = len(d.Added)
	}
	if len(d.Removed) > 0 {
		var removedMods []v1.FeatureModified
		for _, r := range d.Removed {
			if r.Diff != nil {
				removedMods = append(removedMods, *r.Diff)
			}
		}
		base := pluralize(len(d.Removed), "feature no longer matched your search",
			"features no longer matched your search")
		details := generateCategoryDetails(removedMods)
		parts = append(parts, buildCategoryText(base, details))
		c.Removed = len(d.Removed)
	}
	if len(d.Deleted) > 0 {
		base := pluralize(len(d.Deleted), "feature deleted", "features deleted")
		parts = append(parts, base)
		c.Deleted = len(d.Deleted)
	}
	if len(d.Moves) > 0 {
		base := pluralize(len(d.Moves), "feature moved/renamed", "features moved/renamed")
		parts = append(parts, base)
		c.Moved = len(d.Moves)
	}
	if len(d.Splits) > 0 {
		base := pluralize(len(d.Splits), "feature split", "features split")
		parts = append(parts, base)
		c.Split = len(d.Splits)
	}
	if len(d.Modified) > 0 {
		for _, m := range d.Modified {
			if len(m.BrowserChanges) > 0 {
				c.UpdatedImpl++
			}
			if m.NameChange != nil {
				c.UpdatedRename++
			}
			if m.BaselineChange != nil {
				c.UpdatedBaseline++
			}
		}

		base := pluralize(len(d.Modified), "feature updated", "features updated")
		details := generateCategoryDetails(d.Modified)
		parts = append(parts, buildCategoryText(base, details))
		c.Updated = len(d.Modified)
	}

	text := "No changes detected"
	if len(parts) > 0 {
		text = strings.Join(parts, ", ")
	}

	return c, text
}

func (g FeatureDiffV1SummaryGenerator) generateHighlights(d v1.FeatureDiff) ([]SummaryHighlight, bool) {
	var highlights []SummaryHighlight
	var truncated bool

	if highlights, truncated = g.processModified(highlights, d.Modified); truncated {
		return highlights, true
	}

	if highlights, truncated = g.processAdded(highlights, d.Added); truncated {
		return highlights, true
	}

	if highlights, truncated = g.processRemoved(highlights, d.Removed); truncated {
		return highlights, true
	}

	if highlights, truncated = g.processDeleted(highlights, d.Deleted); truncated {
		return highlights, true
	}

	if highlights, truncated = g.processMoves(highlights, d.Moves); truncated {
		return highlights, true
	}

	if highlights, truncated = g.processSplits(highlights, d.Splits); truncated {
		return highlights, true
	}

	return highlights, false
}

func (g FeatureDiffV1SummaryGenerator) processModified(highlights []SummaryHighlight,
	modified []v1.FeatureModified) ([]SummaryHighlight, bool) {
	for _, m := range modified {
		if len(highlights) >= MaxHighlights {
			return highlights, true
		}

		h := SummaryHighlight{
			Type:           SummaryHighlightTypeChanged,
			FeatureID:      m.ID,
			FeatureName:    m.Name,
			Docs:           toDocLinks(m.Docs),
			NameChange:     nil,
			BaselineChange: nil,
			BrowserChanges: nil,
			Moved:          nil,
			Split:          nil,
		}

		processBaselineChange(&h, m.BaselineChange)
		processNameChange(&h, m.NameChange)
		processBrowserChanges(&h, m.BrowserChanges)

		highlights = append(highlights, h)
	}

	return highlights, false
}

func processNameChange(h *SummaryHighlight, change *v1.Change[string]) {
	if change == nil {
		return
	}
	h.NameChange = &Change[string]{
		From: change.From,
		To:   change.To,
	}
}

func processBaselineChange(h *SummaryHighlight, change *v1.Change[v1.BaselineState]) {
	if change == nil {
		return
	}
	h.BaselineChange = &Change[BaselineValue]{
		From: toBaselineValue(change.From),
		To:   toBaselineValue(change.To),
	}
}

func processBrowserChanges(h *SummaryHighlight, changes map[v1.SupportedBrowsers]*v1.Change[v1.BrowserState]) {
	if len(changes) == 0 {
		return
	}
	h.BrowserChanges = make(map[BrowserName]*Change[BrowserValue])
	for b, c := range changes {
		if c == nil {
			continue
		}
		var key BrowserName
		switch b {
		case v1.Chrome:
			key = BrowserChrome
		case v1.ChromeAndroid:
			key = BrowserChromeAndroid
		case v1.Edge:
			key = BrowserEdge
		case v1.Firefox:
			key = BrowserFirefox
		case v1.FirefoxAndroid:
			key = BrowserFirefoxAndroid
		case v1.Safari:
			key = BrowserSafari
		case v1.SafariIos:
			key = BrowserSafariIos
		default:
			continue
		}
		h.BrowserChanges[key] = &Change[BrowserValue]{
			From: toBrowserValue(c.From),
			To:   toBrowserValue(c.To),
		}
	}
}

func (g FeatureDiffV1SummaryGenerator) processAdded(highlights []SummaryHighlight,
	added []v1.FeatureAdded) ([]SummaryHighlight, bool) {
	for _, a := range added {
		if len(highlights) >= MaxHighlights {
			return highlights, true
		}
		highlights = append(highlights, SummaryHighlight{
			Type:           SummaryHighlightTypeAdded,
			FeatureID:      a.ID,
			FeatureName:    a.Name,
			Docs:           toDocLinks(a.Docs),
			NameChange:     nil,
			BaselineChange: nil,
			BrowserChanges: nil,
			Moved:          nil,
			Split:          nil,
		})
	}

	return highlights, false
}

func (g FeatureDiffV1SummaryGenerator) processRemoved(highlights []SummaryHighlight,
	removed []v1.FeatureRemoved) ([]SummaryHighlight, bool) {
	for _, r := range removed {
		if len(highlights) >= MaxHighlights {
			return highlights, true
		}
		h := SummaryHighlight{
			Type:           SummaryHighlightTypeRemoved,
			FeatureID:      r.ID,
			FeatureName:    r.Name,
			Docs:           nil,
			Moved:          nil,
			Split:          nil,
			BaselineChange: nil,
			NameChange:     nil,
			BrowserChanges: nil,
		}
		if r.Diff != nil {
			processBaselineChange(&h, r.Diff.BaselineChange)
			processNameChange(&h, r.Diff.NameChange)
			processBrowserChanges(&h, r.Diff.BrowserChanges)
		}
		highlights = append(highlights, h)
	}

	return highlights, false
}

func (g FeatureDiffV1SummaryGenerator) processDeleted(highlights []SummaryHighlight,
	deleted []v1.FeatureDeleted) ([]SummaryHighlight, bool) {
	for _, r := range deleted {
		if len(highlights) >= MaxHighlights {
			return highlights, true
		}
		highlights = append(highlights, SummaryHighlight{
			Type:           SummaryHighlightTypeDeleted,
			FeatureID:      r.ID,
			FeatureName:    r.Name,
			Docs:           nil,
			Moved:          nil,
			Split:          nil,
			BaselineChange: nil,
			NameChange:     nil,
			BrowserChanges: nil,
		})
	}

	return highlights, false
}

func (g FeatureDiffV1SummaryGenerator) processMoves(highlights []SummaryHighlight,
	moves []v1.FeatureMoved) ([]SummaryHighlight, bool) {
	for _, m := range moves {
		if len(highlights) >= MaxHighlights {
			return highlights, true
		}
		highlights = append(highlights, SummaryHighlight{
			Type:        SummaryHighlightTypeMoved,
			FeatureID:   m.ToID, // Use new ID after move
			FeatureName: m.ToName,
			Moved: &Change[FeatureRef]{
				From: FeatureRef{
					ID:         m.FromID,
					Name:       m.FromName,
					QueryMatch: "",
				},
				To: FeatureRef{
					ID:         m.ToID,
					Name:       m.ToName,
					QueryMatch: toQueryMatchStatus(m.QueryMatch),
				},
			},
			BrowserChanges: nil,
			BaselineChange: nil,
			NameChange:     nil,
			Docs:           nil,
			Split:          nil,
		})
	}

	return highlights, false
}

func (g FeatureDiffV1SummaryGenerator) processSplits(highlights []SummaryHighlight,
	splits []v1.FeatureSplit) ([]SummaryHighlight, bool) {
	for _, split := range splits {
		if len(highlights) >= MaxHighlights {
			return highlights, true
		}
		var to []FeatureRef
		for _, t := range split.To {
			to = append(to, FeatureRef{
				ID:         t.ID,
				Name:       t.Name,
				QueryMatch: toQueryMatchStatus(t.QueryMatch),
			})
		}
		highlights = append(highlights, SummaryHighlight{
			Type:        SummaryHighlightTypeSplit,
			FeatureID:   split.FromID,
			FeatureName: split.FromName,
			Split: &SplitChange{
				From: FeatureRef{
					ID:         split.FromID,
					Name:       split.FromName,
					QueryMatch: "",
				},
				To: to,
			},
			Moved:          nil,
			BrowserChanges: nil,
			BaselineChange: nil,
			NameChange:     nil,
			Docs:           nil,
		})
	}

	return highlights, false
}

func toQueryMatchStatus(s v1.QueryMatchStatus) QueryMatchStatus {
	switch s {
	case v1.QueryMatchMatch:
		return QueryMatchMatch
	case v1.QueryMatchNoMatch:
		return QueryMatchNoMatch
	}

	return ""
}

func toDocLinks(docs *v1.Docs) *Docs {
	if docs == nil {
		return nil
	}
	ret := new(Docs)
	mdnDocs := make([]DocLink, 0, len(docs.MdnDocs))
	for _, d := range docs.MdnDocs {
		mdnDocs = append(mdnDocs, DocLink{
			URL:   d.URL,
			Title: d.Title,
			Slug:  d.Slug,
		})
	}
	ret.MDNDocs = mdnDocs

	return ret
}

func toBaselineValue(s v1.BaselineState) BaselineValue {
	val := BaselineValue{
		Status:   BaselineStatusUnknown,
		LowDate:  nil,
		HighDate: nil,
	}
	if s.Status.IsSet {
		switch s.Status.Value {
		case v1.Limited:
			val.Status = BaselineStatusLimited
		case v1.Newly:
			val.Status = BaselineStatusNewly
		case v1.Widely:
			val.Status = BaselineStatusWidely
		}
	}

	if s.LowDate.IsSet {
		val.LowDate = s.LowDate.Value
	}
	if s.HighDate.IsSet {
		val.HighDate = s.HighDate.Value
	}

	return val
}

func toBrowserValue(s v1.BrowserState) BrowserValue {
	val := BrowserValue{
		Status:  BrowserStatusUnknown,
		Version: nil,
		Date:    nil,
	}
	if s.Status.IsSet {
		switch s.Status.Value {
		case v1.Available:
			val.Status = BrowserStatusAvailable
		case v1.Unavailable:
			val.Status = BrowserStatusUnavailable
		}
	}
	if s.Version.IsSet {
		val.Version = s.Version.Value
	}

	if s.Date.IsSet {
		val.Date = s.Date.Value
	}

	return val
}

type Reason string

const (
	ReasonQueryChanged = "QUERY_CHANGED"
	ReasonDataUpdated  = "DATA_UPDATED"
)

type PublishEventRequest struct {
	EventID       string
	StateID       string
	StateBlobPath string
	DiffID        string
	DiffBlobPath  string
	SearchID      string
	SearchName    string
	Query         string
	Summary       []byte
	Reasons       []Reason
	Frequency     JobFrequency
	GeneratedAt   time.Time
}

type LatestEventInfo struct {
	EventID       string
	StateBlobPath string
}

// JobFrequency defines how often a saved search should be checked.
type JobFrequency string

const (
	FrequencyUnknown   JobFrequency = "UNKNOWN"
	FrequencyImmediate JobFrequency = "IMMEDIATE"
	FrequencyWeekly    JobFrequency = "WEEKLY"
	FrequencyMonthly   JobFrequency = "MONTHLY"
)

type RefreshSearchCommand struct {
	SearchID   string
	SearchName string
	Query      string
	Frequency  JobFrequency
	Timestamp  time.Time
}

type SearchJob struct {
	ID    string
	Name  string
	Query string
}

type JobTrigger string

const (
	FeaturePromotedToNewly           JobTrigger = "FEATURE_PROMOTED_TO_NEWLY"
	FeaturePromotedToWidely          JobTrigger = "FEATURE_PROMOTED_TO_WIDELY"
	FeatureRegressedToLimited        JobTrigger = "FEATURE_REGRESSED_TO_LIMITED"
	BrowserImplementationAnyComplete JobTrigger = "BROWSER_IMPLEMENTATION_ANY_COMPLETE"
)

type WebhookType string

const (
	WebhookTypeSlack WebhookType = "slack"
)

const redactedLogValue = "[REDACTED]"

// EmailSubscriber represents a subscriber using an Email channel.
type EmailSubscriber struct {
	SubscriptionID string
	UserID         string
	Triggers       []JobTrigger
	EmailAddress   string
	ChannelID      string
}

// LogValue redacts EmailAddress from structured logs.
func (s EmailSubscriber) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("subscription_id", s.SubscriptionID), slog.String("user_id", s.UserID),
		slog.String("channel_id", s.ChannelID), slog.String("email_address", redactedLogValue),
	)
}

// WebhookSubscriber represents a subscriber using a Webhook channel.
type WebhookSubscriber struct {
	SubscriptionID string
	UserID         string
	Triggers       []JobTrigger
	WebhookURL     string
	WebhookType    WebhookType
	ChannelID      string
}

// LogValue redacts WebhookURL from structured logs.
func (s WebhookSubscriber) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("subscription_id", s.SubscriptionID),
		slog.String("user_id", s.UserID),
		slog.String("channel_id", s.ChannelID),
		slog.String("webhook_type", string(s.WebhookType)),
		slog.String("webhook_url", redactedLogValue),
	)
}

// SubscriberSet groups subscribers by channel type to avoid runtime type assertions.
type SubscriberSet struct {
	Emails   []EmailSubscriber
	Webhooks []WebhookSubscriber
}

// LogValue summarizes subscriber counts without logging nested emails or webhook URLs.
func (s SubscriberSet) LogValue() slog.Value {
	return slog.GroupValue(
		slog.Int("email_count", len(s.Emails)),
		slog.Int("webhook_count", len(s.Webhooks)),
	)
}

// DeliveryMetadata contains the necessary context from the original event
// required for rendering notifications (e.g. generating links), decoupled from the upstream event format.
type DeliveryMetadata struct {
	EventID     string
	SearchID    string
	SearchName  string
	Query       string
	Frequency   JobFrequency
	GeneratedAt time.Time
}

type DispatchEventMetadata struct {
	EventID     string
	SearchID    string
	SearchName  string
	Frequency   JobFrequency
	Query       string
	GeneratedAt time.Time
}

// EmailDeliveryJob represents a task to send an email.
type EmailDeliveryJob struct {
	SubscriptionID string
	RecipientEmail string
	ChannelID      string
	Triggers       []JobTrigger
	// SummaryRaw is the opaque JSON payload describing the event.
	SummaryRaw []byte
	// Metadata contains context for links and tracking.
	Metadata DeliveryMetadata
}

// LogValue implements slog.LogValuer to redact RecipientEmail PII from structured logs.
func (j EmailDeliveryJob) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("subscription_id", j.SubscriptionID),
		slog.String("channel_id", j.ChannelID),
		slog.String("recipient_email", redactedLogValue),
		slog.String("event_id", j.Metadata.EventID),
	)
}

type IncomingEmailDeliveryJob struct {
	EmailDeliveryJob
	// The ID from the queued event for this specific email job.
	// This will be generated by the queuing service.
	// This is different from the EventID in the Metadata which is for the original event that triggered
	// the event producer in the very beginning.
	EmailEventID string
}

// LogValue redacts RecipientEmail while preserving EmailEventID in structured logs.
func (j IncomingEmailDeliveryJob) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("email_event_id", j.EmailEventID),
		slog.Any("job", j.EmailDeliveryJob),
	)
}

// WebhookDeliveryJob represents a task to send a webhook.
type WebhookDeliveryJob struct {
	SubscriptionID string
	WebhookURL     string
	WebhookType    WebhookType
	ChannelID      string
	Triggers       []JobTrigger
	// SummaryRaw is the opaque JSON payload describing the event.
	SummaryRaw []byte
	// Metadata contains context for links and tracking.
	Metadata DeliveryMetadata
}

// LogValue implements slog.LogValuer to redact WebhookURL from structured logs.
func (j WebhookDeliveryJob) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("subscription_id", j.SubscriptionID),
		slog.String("channel_id", j.ChannelID),
		slog.String("webhook_type", string(j.WebhookType)),
		slog.String("webhook_url", redactedLogValue),
		slog.String("event_id", j.Metadata.EventID),
	)
}

type IncomingWebhookDeliveryJob struct {
	WebhookDeliveryJob
	// The ID from the queued event for this specific webhook job.
	// This will be generated by the queuing service.
	WebhookEventID string
}

// LogValue redacts WebhookURL while preserving WebhookEventID in structured logs.
func (j IncomingWebhookDeliveryJob) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("webhook_event_id", j.WebhookEventID),
		slog.Any("job", j.WebhookDeliveryJob),
	)
}

var (
	// ErrUnrecoverableSystemFailureEmailSending indicates that there's a system failure that should not be retried.
	// Examples: System auth issue.
	ErrUnrecoverableSystemFailureEmailSending = errors.New("unrecoverable user failure trying to send email")
	// ErrUnrecoverableUserFailureEmailSending indicates that there's a user failure that should not be retried.
	// Examples: Bad email address.
	ErrUnrecoverableUserFailureEmailSending = errors.New("unrecoverable user failure trying to send email")
)

// FilterHighlights filters highlights based on triggers.
func FilterHighlights(highlights []SummaryHighlight, triggers []JobTrigger) []SummaryHighlight {
	if len(triggers) == 0 {
		return highlights
	}

	var filtered []SummaryHighlight
	for _, h := range highlights {
		matched := slices.ContainsFunc(triggers, h.MatchesTrigger)
		if matched {
			filtered = append(filtered, h)
		}
	}

	return filtered
}
