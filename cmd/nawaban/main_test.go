package main

import (
	"bufio"
	"encoding/json"
	"net"
	"os"
	"strings"
	"sync"
	"testing"
)

func TestSocketPathFor(t *testing.T) {
	shortDir := "/tmp/nawaban-short"
	if got := socketPathFor(shortDir); got != "/tmp/nawaban-short/nawaban.sock" {
		t.Fatalf("expected direct path, got %s", got)
	}
	longDir := "/tmp/" + strings.Repeat("a", 120)
	got := socketPathFor(longDir)
	if len(got) > 100 || !strings.HasPrefix(got, "/tmp/nawaban-") || !strings.HasSuffix(got, ".sock") {
		t.Fatalf("expected hashed /tmp fallback <= 100 bytes, got %s (len=%d)", got, len(got))
	}
}

func TestShouldReadStdin(t *testing.T) {
	if !shouldReadStdin([]string{"hook", "claude", "PreToolUse"}) {
		t.Fatal("expected hook to read stdin")
	}
	if !shouldReadStdin([]string{"status", "--line"}) {
		t.Fatal("expected status --line to read stdin")
	}
	if !shouldReadStdin([]string{"create", "X-1", "-"}) {
		t.Fatal("expected dash arg to read stdin")
	}
	if shouldReadStdin([]string{"status", "--project", "nawaban"}) {
		t.Fatal("expected plain status not to block on stdin")
	}
}

func TestBackendRouting(t *testing.T) {
	t.Setenv("HC_TERMINAL_ID", "")
	t.Setenv("REX_BLOCK", "")
	t.Setenv("NAWABAN_BACKEND", "")
	t.Setenv("NWR_BACKEND", "")

	if shouldRouteToDaemon([]string{"dispatch", "T-1"}) {
		t.Fatal("expected default herdr dispatch to stay on node cli")
	}
	if !shouldRouteToDaemon([]string{"dispatch", "T-1", "--backend", "rex"}) {
		t.Fatal("expected --backend rex dispatch to route to daemon")
	}
	t.Setenv("REX_BLOCK", "block:01a24673-30f3-7426-bf44-de533c4e882a")
	if !shouldRouteToDaemon([]string{"orchestrator"}) {
		t.Fatal("expected REX_BLOCK orchestrator to route to daemon")
	}
	if shouldRouteToDaemon([]string{"dispatch", "T-1", "--backend=herdr"}) {
		t.Fatal("expected explicit --backend=herdr to override REX_BLOCK")
	}
	t.Setenv("HC_TERMINAL_ID", "t1")
	if shouldRouteToDaemon([]string{"dispatch", "T-1"}) {
		t.Fatal("expected HC_TERMINAL_ID to win over REX_BLOCK when no explicit backend set")
	}
}

func TestRoundTripLargePayloadAndConcurrency(t *testing.T) {
	dir := t.TempDir()
	sock := socketPathFor(dir)
	defer os.Remove(sock)
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer ln.Close()

	large := strings.Repeat("0123456789abcdef", 8192)
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				line, err := bufio.NewReader(conn).ReadBytes('\n')
				if err != nil {
					return
				}
				var req RpcRequest
				_ = json.Unmarshal(line, &req)
				resp := RpcResponse{Code: 0, Stdout: req.Args[0] + ":" + large}
				b, _ := json.Marshal(resp)
				_, _ = conn.Write(append(b, '\n'))
			}(c)
		}
	}()

	var wg sync.WaitGroup
	errs := make(chan error, 10)
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			conn, err := net.Dial("unix", sock)
			if err != nil {
				errs <- err
				return
			}
			payload, _ := json.Marshal(RpcRequest{Args: []string{"ping"}, Cwd: dir})
			resp, err := roundTrip(conn, append(payload, '\n'))
			if err != nil {
				errs <- err
				return
			}
			if resp.Code != 0 || len(resp.Stdout) != len("ping:")+len(large) {
				errs <- os.ErrInvalid
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("concurrent roundTrip failed: %v", err)
	}
}
