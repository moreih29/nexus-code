package git

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/nexus-code/nexus-code/internal/proto"
)

type RemoteAddParams struct {
	Cwd  string `json:"cwd,omitempty"`
	Name string `json:"name"`
	URL  string `json:"url"`
}

type RemoteRemoveParams struct {
	Cwd  string `json:"cwd,omitempty"`
	Name string `json:"name"`
}

func (s *Service) RemoteAdd(ctx context.Context, raw json.RawMessage) (any, error) {
	var p RemoteAddParams
	if len(raw) == 0 || json.Unmarshal(raw, &p) != nil {
		return nil, proto.ProtocolError("git.remote.add params must include name and url")
	}
	remoteName, err := normalizeRequiredRemoteName(p.Name)
	if err != nil {
		return nil, err
	}
	url := strings.TrimSpace(p.URL)
	if url == "" {
		return nil, proto.ProtocolError("git.remote.add url is required")
	}
	if strings.Contains(url, "\x00") {
		return nil, proto.ProtocolError("git.remote.add url must not contain NUL")
	}
	if strings.Contains(p.Cwd, "\x00") {
		return nil, proto.ProtocolError("git.remote.add cwd must not contain NUL")
	}

	args := []string{"remote", "add", remoteName, url}
	return nil, s.mustRun(ctx, p.Cwd, args, nil, false)
}

func (s *Service) RemoteRemove(ctx context.Context, raw json.RawMessage) (any, error) {
	var p RemoteRemoveParams
	if len(raw) == 0 || json.Unmarshal(raw, &p) != nil {
		return nil, proto.ProtocolError("git.remote.remove params must include name")
	}
	remoteName, err := normalizeRequiredRemoteName(p.Name)
	if err != nil {
		return nil, err
	}
	if strings.Contains(p.Cwd, "\x00") {
		return nil, proto.ProtocolError("git.remote.remove cwd must not contain NUL")
	}

	args := []string{"remote", "remove", remoteName}
	stderr, code, err := s.runQuiet(ctx, p.Cwd, args, nil, false)
	if err != nil {
		return nil, err
	}
	if code != 0 {
		if Classify(stderr) == KindRemoteNotFound || isNoSuchRemoteStderr(stderr) {
			return nil, classifiedFailure(KindRemoteNotFound, MessageForKind(KindRemoteNotFound, MessageContext{Args: args}))
		}
		return nil, gitError(args, stderr, code)
	}
	return nil, nil
}

func isNoSuchRemoteStderr(stderr string) bool {
	lower := strings.ToLower(stderr)
	return strings.Contains(lower, "no such remote")
}
