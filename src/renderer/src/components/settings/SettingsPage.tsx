import { useState, useCallback } from "react";
import { Settings, Globe, Info, Plug, Server, Bug, Database, Workflow, FolderLock, BookOpen, SquareTerminal } from "lucide-react";
import { SkillsSettingsPanel } from "./SkillsSettingsPanel";
import { ModelSettingsPanel } from "./ModelSettingsPanel";
import { MCPSettingsPanel } from "./MCPSettingsPanel";
import { McpToolsPanel } from "./McpToolsPanel";
import { InferenceProviderSettingsPanel } from "./InferenceProviderSettingsPanel";
import { DebugSettings } from "./DebugSettings";
import { RagSettings } from "./RagSettings";
import { MultiAgentSettingsPanel } from "./MultiAgentSettingsPanel";
import { FsAccessSettingsPanel } from "./FsAccessSettingsPanel";
import { ShellToolingSettingsPanel } from "./ShellToolingSettingsPanel";
import { version, author } from "../../../../../package.json";

export type SettingsTab = "model" | "websearch" | "tools" | "files" | "shell" | "skills" | "backend" | "rag" | "agents" | "debug" | "about";

interface SettingsPageProps {
  onClose: () => void;
  // Called by ModelSettingsPanel to report that a reload is in-flight,
  // so the X button is blocked while lms unload→load is running.
  onReloadingChange?: (reloading: boolean) => void;
  /** Tab to open on (default: model). */
  initialTab?: SettingsTab;
}

function TabItem({
  icon,
  label,
  active,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  const [hovered, setHovered] = useState(false);

  return (
    <button
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        display:       'flex',
        alignItems:    'stretch',
        width:         '100%',
        background:    'transparent',
        border:        'none',
        borderBottom:  '0.5px solid rgba(255,255,255,0.03)',
        cursor:        'pointer',
        padding:       0,
        textAlign:     'left',
        transition:    'background 120ms ease',
      }}
    >
      {/* Left accent bar — same pattern as ChatItem */}
      <div
        style={{
          width:      2,
          flexShrink: 0,
          alignSelf:  'stretch',
          background: active
            ? 'rgba(229,57,53,0.6)'
            : hovered
            ? 'rgba(255,255,255,0.1)'
            : 'transparent',
          transition: 'background 120ms ease',
        }}
      />

      {/* Content */}
      <div
        style={{
          display:    'flex',
          alignItems: 'center',
          gap:        9,
          padding:    '10px 12px',
          flex:       1,
          minWidth:   0,
        }}
      >
        {/* Icon */}
        <span
          style={{
            flexShrink:  0,
            display:     'flex',
            alignItems:  'center',
            color:       active
              ? 'rgba(229,57,53,0.85)'
              : 'rgba(255,255,255,0.55)',
            opacity:     active ? 1 : hovered ? 0.55 : 0.3,
            transition:  'opacity 120ms ease, color 120ms ease',
            width:       14,
            height:      14,
          }}
        >
          {icon}
        </span>

        {/* Label */}
        <span
          style={{
            fontFamily:   'inherit',
            fontSize:     12,
            fontWeight:   active ? 500 : 400,
            color:        active
              ? 'rgba(255,255,255,0.88)'
              : hovered
              ? 'rgba(255,255,255,0.65)'
              : 'rgba(255,255,255,0.38)',
            whiteSpace:   'nowrap',
            overflow:     'hidden',
            textOverflow: 'ellipsis',
            transition:   'color 120ms ease',
          }}
        >
          {label}
        </span>
      </div>
    </button>
  );
}

function AboutPanel() {
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-base font-semibold text-content-primary mb-1">
          Desktop Intelligence
        </h2>
        <p className="text-sm text-content-muted">
          One Interface. Every model.
        </p>
      </div>
      <div className="space-y-3 text-sm">
        <div className="flex items-center justify-between py-2.5 border-b border-surface-border/30">
          <span className="text-content-secondary">Version</span>
          <span className="text-content-primary font-mono">{version}</span>
        </div>
        <div className="flex items-center justify-between py-2.5 border-b border-surface-border/30">
          <span className="text-content-secondary">Author</span>
          <span className="text-content-primary">{author}</span>
        </div>
        <div className="flex items-center justify-between py-2.5">
          <span className="text-content-secondary">Changelog</span>
          <a
            href="https://github.com/kg912/desktop-intelligence/blob/main/CHANGELOG.md"
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent-500 hover:text-accent-400 transition-colors underline underline-offset-2"
          >
            View on GitHub
          </a>
        </div>
      </div>
    </div>
  );
}

export function SettingsPage({ onClose, onReloadingChange, initialTab = "model" }: SettingsPageProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  // Track whether ModelSettingsPanel is mid-reload so we block the X.
  const [isReloading, setIsReloading] = useState(false);

  const handleReloadingChange = useCallback((r: boolean) => {
    setIsReloading(r);
    onReloadingChange?.(r);
  }, [onReloadingChange]);

  const safeClose = useCallback(() => {
    if (isReloading) return;
    onClose();
  }, [isReloading, onClose]);

  const paddingTop = tab === "about" ? 160 : tab === "tools" ? 40 : tab === "backend" ? 60 : tab === "rag" ? 60 : tab === "debug" ? 60 : 60;

  return (
    <div className="flex h-full w-full" style={{ background: "#0f0f0f" }}>
      {/* Left nav */}
      <div
        className="flex flex-col"
        style={{
          width: 260,
          background: "#111",
          borderRight: "1px solid #1f1f1f",
          flexShrink: 0,
        }}
      >
        {/* Extra left padding clears macOS traffic light buttons (~70px wide at x=16) */}
        <div
          className="flex items-center justify-between border-b border-surface-border/30"
          style={
            {
              paddingTop: 18,
              paddingBottom: 14,
              paddingLeft: 80,
              paddingRight: 16,
              WebkitAppRegion: "drag",
            } as React.CSSProperties
          }
        >
          <span
            className="text-sm font-semibold text-white"
            style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
          >
            Settings
          </span>
          <button
            onClick={safeClose}
            disabled={isReloading}
            className={isReloading
              ? "text-content-muted/30 cursor-not-allowed text-lg leading-none"
              : "text-content-muted hover:text-white transition-colors text-lg leading-none"}
            aria-label={isReloading ? "Cannot close while reloading model" : "Close settings"}
            title={isReloading ? "Wait for model reload to finish" : undefined}
            style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
          >
            ✕
          </button>
        </div>
        {/* Nav items — same top offset as content panel */}
        <nav style={{ paddingTop: 160 }}>
          <div style={{ paddingTop: 4, paddingBottom: 4 }}>
            <TabItem
              icon={<Settings size={15} />}
              label="Model"
              active={tab === "model"}
              onClick={() => setTab("model")}
            />
            <TabItem
              icon={<Globe size={15} />}
              label="Web Search"
              active={tab === "websearch"}
              onClick={() => setTab("websearch")}
            />
            <TabItem
              icon={<Plug size={15} />}
              label="MCP Servers"
              active={tab === "tools"}
              onClick={() => setTab("tools")}
            />
            <TabItem
              icon={<FolderLock size={15} />}
              label="File System Access"
              active={tab === "files"}
              onClick={() => setTab("files")}
            />
            <TabItem
              icon={<SquareTerminal size={15} />}
              label="Shell Tooling"
              active={tab === "shell"}
              onClick={() => setTab("shell")}
            />
            <TabItem
              icon={<BookOpen size={15} />}
              label="Skills"
              active={tab === "skills"}
              onClick={() => setTab("skills")}
            />
            <TabItem
              icon={<Server size={15} />}
              label="Backend"
              active={tab === "backend"}
              onClick={() => setTab("backend")}
            />
            <TabItem
              icon={<Database size={15} />}
              label="RAG"
              active={tab === "rag"}
              onClick={() => setTab("rag")}
            />
            <TabItem
              icon={<Workflow size={15} />}
              label="Multi-Agent"
              active={tab === "agents"}
              onClick={() => setTab("agents")}
            />
            <TabItem
              icon={<Bug size={15} />}
              label="Debug"
              active={tab === "debug"}
              onClick={() => setTab("debug")}
            />
            <TabItem
              icon={<Info size={15} />}
              label="About"
              active={tab === "about"}
              onClick={() => setTab("about")}
            />
          </div>
        </nav>
      </div>

      {/* Content — same top offset as nav, horizontally centred inner block */}
      <div className="flex-1 overflow-y-auto">
        <div
          className="mx-auto px-12 pb-8 w-full"
          style={{ maxWidth: tab === "skills" ? 980 : 720, paddingTop: tab === "skills" ? 40 : paddingTop }}
        >
          {tab === "model"     && <ModelSettingsPanel onReloadingChange={handleReloadingChange} />}
          {tab === "websearch" && <MCPSettingsPanel />}
          {tab === "tools"     && <McpToolsPanel />}
          {tab === "files"     && <FsAccessSettingsPanel />}
          {tab === "shell"     && <ShellToolingSettingsPanel />}
          {tab === "skills"    && <SkillsSettingsPanel />}
          {tab === "backend"   && <InferenceProviderSettingsPanel />}
          {tab === "rag"       && <RagSettings />}
          {tab === "agents"    && <MultiAgentSettingsPanel />}
          {tab === "debug"     && <DebugSettings />}
          {tab === "about"     && <AboutPanel />}
        </div>
      </div>
    </div>
  );
}
