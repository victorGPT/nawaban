package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
)

const rpcTimeout = 35 * time.Second

var forwardedEnvKeys = []string{
	"BOARD_PROFILE",
	"CODEX_THREAD_ID",
	"ANTIGRAVITY_CONVERSATION_ID",
	"CLAUDE_CODE_SESSION_ID",
	"CLAUDECODE",
	"CLAUDE_CODE_AUTO_COMPACT_WINDOW",
	"CLAUDE_PROJECT_DIR",
	"HC_TERMINAL_ID",
	"REX_BLOCK",
	"REX_BIN",
	"NAWABAN_BACKEND",
	"NWR_BACKEND",
	"NAWABAN_HOST",
	"NWR_HOST",
	"NAWABAN_OWNER",
	"NAWABAN_BOARD_DIR",
	"NAWABAN_BOARD_PORT",
	"GH_TOKEN",
	"GITHUB_TOKEN",
	"PATH",
}

type RpcRequest struct {
	Args  []string          `json:"args"`
	Cwd   string            `json:"cwd"`
	Stdin string            `json:"stdin,omitempty"`
	Env   map[string]string `json:"env,omitempty"`
}

type RpcResponse struct {
	Code   int    `json:"code"`
	Stdout string `json:"stdout"`
	Stderr string `json:"stderr"`
	Tty    string `json:"tty,omitempty"`
}

func defaultBoardDir() string {
	if v := os.Getenv("NAWABAN_BOARD_DIR"); v != "" {
		return v
	}
	h, _ := os.UserHomeDir()
	return filepath.Join(h, ".nawaban", "board")
}

func socketPathFor(dir string) string {
	primary := filepath.Join(dir, "nawaban.sock")
	if len(primary) <= 100 {
		return primary
	}
	sum := sha256.Sum256([]byte(dir))
	return "/tmp/nawaban-" + hex.EncodeToString(sum[:])[:12] + ".sock"
}

func resolveCoreBin() (string, error) {
	if v := os.Getenv("NAWABAN_CORE_BIN"); v != "" {
		return v, nil
	}
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	return filepath.Join(filepath.Dir(exe), "nawaban-core"), nil
}

func collectEnv() map[string]string {
	var env map[string]string
	for _, k := range forwardedEnvKeys {
		if v, ok := os.LookupEnv(k); ok {
			if env == nil {
				env = make(map[string]string, 6)
			}
			env[k] = v
		}
	}
	return env
}

var fastDaemonCommands = map[string]bool{
	"hook":    true,
	"status":  true,
	"json":    true,
	"board":   true,
	"osc":     true,
	"version": true,
	"backup":  true,
	"daemon":  true,
	"help":    true,
	"-h":      true,
	"--help":  true,
}

var rexDaemonCommands = map[string]bool{
	"orchestrator": true,
	"dispatch":     true,
	"tell":         true,
	"retire":       true,
}

func isRexBackend(args []string) bool {
	for i := 0; i < len(args); i++ {
		if args[i] == "--backend" && i+1 < len(args) {
			return args[i+1] == "rex"
		}
		if args[i] == "--backend=rex" {
			return true
		}
		if args[i] == "--backend=herdr" {
			return false
		}
	}
	if v := os.Getenv("NAWABAN_BACKEND"); v != "" {
		return v == "rex"
	}
	if v := os.Getenv("NWR_BACKEND"); v != "" {
		return v == "rex"
	}
	if os.Getenv("HC_TERMINAL_ID") != "" {
		return false
	}
	return os.Getenv("REX_BLOCK") != ""
}

func firstCommandWord(args []string) string {
	for i := 0; i < len(args); i++ {
		if args[i] == "--backend" {
			i++
			continue
		}
		if len(args[i]) > 10 && args[i][:10] == "--backend=" {
			continue
		}
		return args[i]
	}
	return ""
}

func hasDeltaOrSinceFlag(args []string) bool {
	for _, a := range args {
		if a == "--delta" || a == "--since" || (len(a) > 8 && a[:8] == "--since=") {
			return true
		}
	}
	return false
}

func shouldRouteToDaemon(args []string) bool {
	cmd := firstCommandWord(args)
	if cmd == "" || fastDaemonCommands[cmd] {
		return true
	}
	if cmd == "show" && hasDeltaOrSinceFlag(args) {
		return true
	}
	return isRexBackend(args) && rexDaemonCommands[cmd]
}

func resolveNodeCli() (string, string, error) {
	pluginDir := os.Getenv("NAWABAN_PLUGIN_DIR")
	if pluginDir == "" {
		exe, err := os.Executable()
		if err != nil {
			return "", "", err
		}
		if real, err := filepath.EvalSymlinks(exe); err == nil {
			exe = real
		}
		pluginDir = filepath.Dir(filepath.Dir(exe))
	}
	cliPath := filepath.Join(pluginDir, "board", "src", "cli.ts")
	if _, err := os.Stat(cliPath); err != nil {
		return "", "", err
	}
	nodeBin, err := exec.LookPath("node")
	if err != nil {
		return "", "", err
	}
	return nodeBin, cliPath, nil
}

func execNodeCli(args []string) int {
	nodeBin, cliPath, err := resolveNodeCli()
	if err != nil {
		return execCoreDirect(args)
	}
	argv := append([]string{nodeBin, cliPath}, args...)
	if err := syscall.Exec(nodeBin, argv, os.Environ()); err != nil {
		fmt.Fprintf(os.Stderr, "nawaban: exec %s %s failed: %v\n", nodeBin, cliPath, err)
		return 1
	}
	return 0
}

func execCoreDirect(args []string) int {
	coreBin, err := resolveCoreBin()
	if err != nil {
		fmt.Fprintf(os.Stderr, "nawaban: %v\n", err)
		return 1
	}
	if err := syscall.Exec(coreBin, append([]string{coreBin}, args...), os.Environ()); err != nil {
		fmt.Fprintf(os.Stderr, "nawaban: exec %s failed: %v\n", coreBin, err)
		return 1
	}
	return 0
}

func roundTrip(conn net.Conn, payload []byte) (*RpcResponse, error) {
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(rpcTimeout))
	if _, err := conn.Write(payload); err != nil {
		return nil, err
	}
	line, err := bufio.NewReaderSize(conn, 64*1024).ReadBytes('\n')
	if err != nil && len(line) == 0 {
		return nil, err
	}
	var resp RpcResponse
	if err := json.Unmarshal(line, &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}

func dialOrSpawn(sockPath string) (net.Conn, error) {
	if conn, err := net.DialTimeout("unix", sockPath, 200*time.Millisecond); err == nil {
		return conn, nil
	}
	coreBin, err := resolveCoreBin()
	if err != nil {
		return nil, err
	}
	devNull, err := os.OpenFile(os.DevNull, os.O_RDWR, 0)
	if err != nil {
		return nil, err
	}
	defer devNull.Close()

	cmd := exec.Command(coreBin, "daemon")
	cmd.Stdin, cmd.Stdout, cmd.Stderr = devNull, devNull, devNull
	cmd.Env = os.Environ()
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("failed to start nawaban daemon (%s): %w", coreBin, err)
	}

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if conn, err := net.DialTimeout("unix", sockPath, 200*time.Millisecond); err == nil {
			return conn, nil
		}
		time.Sleep(5 * time.Millisecond)
	}
	return nil, fmt.Errorf("nawaban daemon did not become ready at %s", sockPath)
}

func shouldReadStdin(args []string) bool {
	if len(args) == 0 {
		return false
	}
	if args[0] == "hook" {
		return true
	}
	for _, a := range args {
		if a == "-" || a == "--line" {
			return true
		}
	}
	return false
}

func run(args []string) int {
	if os.Getenv("BOARD_URL") != "" {
		if !shouldRouteToDaemon(args) {
			return execNodeCli(args)
		}
		return execCoreDirect(args)
	}

	if !shouldRouteToDaemon(args) {
		return execNodeCli(args)
	}

	boardDir := defaultBoardDir()
	sockPath := socketPathFor(boardDir)
	cwd, _ := os.Getwd()

	if len(args) > 0 {
		switch args[0] {
		case "daemon":
			if len(args) == 1 {
				return execCoreDirect(args)
			}
			if args[1] == "status" || args[1] == "stop" {
				rpcCmd := "__ping"
				if args[1] == "stop" {
					rpcCmd = "__shutdown"
				}
				conn, err := net.DialTimeout("unix", sockPath, 200*time.Millisecond)
				if err != nil {
					if args[1] == "stop" {
						fmt.Println("not running")
						return 0
					}
					fmt.Printf("stopped (%s)\n", sockPath)
					return 1
				}
				payload, _ := json.Marshal(RpcRequest{Args: []string{rpcCmd}, Cwd: cwd})
				if resp, err := roundTrip(conn, append(payload, '\n')); err == nil && resp.Code == 0 {
					if args[1] == "stop" {
						fmt.Println("stopped")
					} else {
						fmt.Printf("running (%s)\n", sockPath)
					}
					return 0
				}
				return 1
			}
			return execCoreDirect(args)
		}
	}

	var stdinStr string
	if shouldReadStdin(args) {
		b, _ := io.ReadAll(os.Stdin)
		stdinStr = string(b)
	}

	payload, err := json.Marshal(RpcRequest{Args: args, Cwd: cwd, Stdin: stdinStr, Env: collectEnv()})
	if err != nil {
		fmt.Fprintf(os.Stderr, "nawaban: %v\n", err)
		return 1
	}
	conn, err := dialOrSpawn(sockPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "nawaban: %v\n", err)
		return 1
	}
	resp, err := roundTrip(conn, append(payload, '\n'))
	if err != nil {
		fmt.Fprintf(os.Stderr, "nawaban: %v\n", err)
		return 1
	}
	if resp.Tty != "" {
		if tty, err := os.OpenFile("/dev/tty", os.O_WRONLY, 0); err == nil {
			_, _ = tty.WriteString(resp.Tty)
			_ = tty.Close()
		}
	}
	if resp.Stdout != "" {
		_, _ = os.Stdout.WriteString(resp.Stdout)
	}
	if resp.Stderr != "" {
		_, _ = os.Stderr.WriteString(resp.Stderr)
	}
	return resp.Code
}

func main() {
	os.Exit(run(os.Args[1:]))
}
