// Package operations shares the scoped styles of the admin forms with Core.
package operations

import (
	"bytes"
	_ "embed"
)

//go:embed forms.css
var forms []byte

//go:embed events.css
var events []byte

//go:embed readiness.css
var readiness []byte

//go:embed guard.css
var guard []byte

//go:embed availability.css
var availability []byte

//go:embed health.css
var health []byte

//go:embed abuse.css
var abuse []byte

//go:embed probes.css
var probes []byte

//go:embed telegram.css
var telegram []byte

var Forms = bytes.Join([][]byte{forms, events, readiness, guard, availability, health, abuse, probes, telegram}, []byte("\n"))
