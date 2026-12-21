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

package workertypes

import (
	"bytes"
	"go/ast"
	"go/parser"
	"go/token"
	"log/slog"
	"os"
	"strings"
	"testing"
)

func TestWebhookLogValuers_RedactSensitiveFields(t *testing.T) {
	//nolint:gosec // Synthetic test URL for redaction assertion.
	const secretURL = "https://hooks.slack.com/services/T0/B0/SYNTHETIC_SECRET"
	const secretEmail = "sensitive-user@example.com"

	//nolint:exhaustruct // Only fields relevant to structured logging are needed.
	job := WebhookDeliveryJob{
		SubscriptionID: "sub-1",
		ChannelID:      "chan-1",
		WebhookType:    WebhookTypeSlack,
		WebhookURL:     secretURL,
		Metadata:       DeliveryMetadata{EventID: "evt-1"},
	}
	incoming := IncomingWebhookDeliveryJob{
		WebhookDeliveryJob: job,
		WebhookEventID:     "wh-evt-1",
	}
	//nolint:exhaustruct // Only fields relevant to structured logging are needed.
	sub := WebhookSubscriber{
		SubscriptionID: "sub-1",
		UserID:         "user-1",
		ChannelID:      "chan-1",
		WebhookType:    WebhookTypeSlack,
		WebhookURL:     secretURL,
	}
	//nolint:exhaustruct // Only fields relevant to structured logging are needed.
	subs := SubscriberSet{
		Emails:   []EmailSubscriber{{SubscriptionID: "sub-1", ChannelID: "chan-1", EmailAddress: secretEmail}},
		Webhooks: []WebhookSubscriber{sub},
	}

	cases := []struct {
		name      string
		val       slog.LogValuer
		wantToken string
	}{
		{"WebhookDeliveryJob", job, "chan-1"},
		{"*WebhookDeliveryJob", &job, "chan-1"},
		{"IncomingWebhookDeliveryJob", incoming, "wh-evt-1"},
		{"*IncomingWebhookDeliveryJob", &incoming, "wh-evt-1"},
		{"WebhookSubscriber", sub, "user-1"},
		{"*WebhookSubscriber", &sub, "user-1"},
		{"SubscriberSet", subs, "webhook_count"},
		{"*SubscriberSet", &subs, "webhook_count"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			for _, format := range []string{"text", "json"} {
				var buf bytes.Buffer
				var handler slog.Handler = slog.NewTextHandler(&buf, nil)
				if format == "json" {
					handler = slog.NewJSONHandler(&buf, nil)
				}
				slog.New(handler).Info("delivering", "payload", tc.val)
				out := buf.String()
				if strings.Contains(out, secretURL) || strings.Contains(out, secretEmail) {
					t.Errorf("%s log leaked secret: %s", format, out)
				}
				if !strings.Contains(out, tc.wantToken) {
					t.Errorf("%s log missing expected field %q: %s", format, tc.wantToken, out)
				}
			}
		})
	}
}

func TestSensitiveStructsImplementLogValuer(t *testing.T) {
	fset := token.NewFileSet()
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatalf("read package dir: %v", err)
	}

	structs := map[string]*ast.StructType{}
	hasLogValue := map[string]bool{}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatalf("parse %s: %v", name, err)
		}
		collectStructsAndLogValuers(file, structs, hasLogValue)
	}

	sensitive := findSensitiveStructs(structs)
	if len(sensitive) == 0 {
		t.Fatal("expected at least one sensitive struct in workertypes")
	}
	for name := range sensitive {
		if !hasLogValue[name] {
			t.Errorf("struct %s contains sensitive data and must implement slog.LogValuer (LogValue())", name)
		}
	}
}

func collectStructsAndLogValuers(file *ast.File, structs map[string]*ast.StructType, hasLogValue map[string]bool) {
	for _, decl := range file.Decls {
		switch d := decl.(type) {
		case *ast.GenDecl:
			collectStructSpecs(d, structs)
		case *ast.FuncDecl:
			if d.Name.Name == "LogValue" && d.Recv != nil && len(d.Recv.List) == 1 {
				if recv := baseIdentName(d.Recv.List[0].Type); recv != "" {
					hasLogValue[recv] = true
				}
			}
		}
	}
}

func collectStructSpecs(d *ast.GenDecl, structs map[string]*ast.StructType) {
	for _, spec := range d.Specs {
		ts, ok := spec.(*ast.TypeSpec)
		if !ok {
			continue
		}
		if st, ok := ts.Type.(*ast.StructType); ok {
			structs[ts.Name.Name] = st
		}
	}
}

func findSensitiveStructs(structs map[string]*ast.StructType) map[string]bool {
	sensitive := map[string]bool{}
	for name, st := range structs {
		if structHasSensitiveField(st) {
			sensitive[name] = true
		}
	}

	changed := true
	for changed {
		changed = false
		for name, st := range structs {
			if sensitive[name] || !structReferencesAny(st, sensitive) {
				continue
			}
			sensitive[name] = true
			changed = true
		}
	}

	return sensitive
}

func structHasSensitiveField(st *ast.StructType) bool {
	if st.Fields == nil {
		return false
	}
	for _, field := range st.Fields.List {
		for _, ident := range field.Names {
			if isSensitiveFieldName(ident.Name) {
				return true
			}
		}
	}

	return false
}

func isSensitiveFieldName(name string) bool {
	lower := strings.ToLower(name)
	for _, token := range []string{"webhookurl", "recipientemail", "emailaddress", "secret", "password"} {
		if strings.Contains(lower, token) {
			return true
		}
	}

	return false
}

func structReferencesAny(st *ast.StructType, targets map[string]bool) bool {
	if st.Fields == nil {
		return false
	}
	for _, field := range st.Fields.List {
		if targets[baseIdentName(field.Type)] {
			return true
		}
	}

	return false
}

func baseIdentName(expr ast.Expr) string {
	switch e := expr.(type) {
	case *ast.Ident:
		return e.Name
	case *ast.StarExpr:
		return baseIdentName(e.X)
	case *ast.ArrayType:
		return baseIdentName(e.Elt)
	case *ast.MapType:
		return baseIdentName(e.Value)
	default:
		return ""
	}
}
