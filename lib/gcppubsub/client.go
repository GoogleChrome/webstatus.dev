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

package gcppubsub

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"cloud.google.com/go/pubsub/v2"
	"github.com/GoogleChrome/webstatus.dev/lib/event"
)

const (
	ackActionAck          = "ack"
	ackActionNack         = "nack"
	ackActionAckPermanent = "ack_permanent"
)

type Client struct {
	client *pubsub.Client
}

// NewClient creates a new Pub/Sub client with OpenTelemetry tracing enabled so worker handler
// logs automatically carry trace correlation fields.
// It automatically respects PUBSUB_EMULATOR_HOST env var.
func NewClient(ctx context.Context, projectID string) (*Client, error) {
	//nolint:exhaustruct // WONTFIX: external struct; unset fields use SDK defaults.
	c, err := pubsub.NewClientWithConfig(ctx, projectID, &pubsub.ClientConfig{
		EnableOpenTelemetryTracing: true,
	})
	if err != nil {
		return nil, errors.Join(ErrFailedToEstablishClient, err)
	}

	return &Client{client: c}, nil
}

func (c *Client) Close() error {
	return c.client.Close()
}

func (c *Client) Publish(ctx context.Context, topicID string, data []byte) (string, error) {
	p := c.client.Publisher(topicID)

	// Publish returns a Result which we must wait on.
	// nolint:exhaustruct // WONTFIX: external struct
	result := p.Publish(ctx, &pubsub.Message{
		Data: data,
	})

	// Block until the result is returned (synchronous publish for safety)
	id, err := result.Get(ctx)
	if err != nil {
		return "", errors.Join(ErrFailedToPublishMessage, err)
	}

	return id, nil
}

func deliveryAttemptValue(attempt *int) int {
	if attempt == nil {
		return 0
	}

	return *attempt
}

func messageAgeMS(publishTime, now time.Time) int64 {
	if publishTime.IsZero() {
		return 0
	}

	return max(now.Sub(publishTime).Milliseconds(), 0)
}

func (c *Client) Subscribe(ctx context.Context, subID string,
	handler func(ctx context.Context, msgID string, data []byte) error) error {
	sub := c.client.Subscriber(subID)

	// Receive blocks until ctx is cancelled.
	err := sub.Receive(ctx, func(ctx context.Context, msg *pubsub.Message) {
		start := time.Now()
		// Execute the worker's handler
		workErr := handler(ctx, msg.ID, msg.Data)
		durationMS := time.Since(start).Milliseconds()
		attempt := deliveryAttemptValue(msg.DeliveryAttempt)
		ageMS := messageAgeMS(msg.PublishTime, start)

		switch {
		case workErr == nil:
			// ACK: Success
			msg.Ack()
			slog.InfoContext(ctx, "processed pubsub message",
				"subscription", subID,
				"msg_id", msg.ID,
				"delivery_attempt", attempt,
				"msg_age_ms", ageMS,
				"duration_ms", durationMS,
				"ack_action", ackActionAck)
		case errors.Is(workErr, event.ErrTransientFailure):
			// NACK: Retry later
			slog.WarnContext(ctx, "transient failure, will retry",
				"subscription", subID,
				"msg_id", msg.ID,
				"delivery_attempt", attempt,
				"msg_age_ms", ageMS,
				"duration_ms", durationMS,
				"ack_action", ackActionNack,
				"error", workErr)
			msg.Nack()
		default:
			// ACK: Permanent failure or unknown error, do not retry
			slog.ErrorContext(ctx, "permanent failure",
				"subscription", subID,
				"msg_id", msg.ID,
				"delivery_attempt", attempt,
				"msg_age_ms", ageMS,
				"duration_ms", durationMS,
				"ack_action", ackActionAckPermanent,
				"error", workErr)
			msg.Ack()
		}
	})

	if err != nil {
		return errors.Join(ErrFailedToReceiveMessage, err)
	}

	return nil
}
