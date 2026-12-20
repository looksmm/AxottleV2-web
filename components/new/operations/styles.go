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

//go:embed guard.css
var guard []byte

var Forms = bytes.Join([][]byte{forms, events, guard}, []byte("\n"))
