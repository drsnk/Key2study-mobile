import React, { useState } from 'react';
import { X } from 'lucide-react';

interface OnboardingModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const DEMO_ROWS = [
  { q: '1', ans: 'A', label: 'Question 1', excerpt: 'A 62-year-old man presents with exertional dyspnea...' },
  { q: '2', ans: 'C', label: 'Question 2', excerpt: 'During rapid ventricular ejection in a healthy adult...' },
  { q: '3', ans: 'D', label: 'Question 3', excerpt: 'Selective beta-1 agonist increases contractility via...' },
];

export const OnboardingModal: React.FC<OnboardingModalProps> = ({ isOpen, onClose }) => {
  const [activeQ, setActiveQ] = useState<string>('2');

  if (!isOpen) return null;

  // Coordinates inside the 760x310 SVG schematic
  const leftBoxes = [
    { q: '1', y: 92, h: 58, midY: 121 },
    { q: '2', y: 162, h: 58, midY: 191 },
    { q: '3', y: 232, h: 58, midY: 261 },
  ];

  const rightRows = [
    { q: '1', ans: 'A', y: 96, h: 42, midY: 117 },
    { q: '2', ans: 'C', y: 138, h: 42, midY: 159 },
    { q: '3', ans: 'D', y: 180, h: 42, midY: 201 },
    { q: '4', ans: 'B', y: 222, h: 42, midY: 243 },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-2.5 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
    >
      <div className="w-full max-w-4xl bg-[var(--bg-canvas)] border border-[var(--border-strong)] flex flex-col max-h-[92dvh]">
        {/* Header */}
        <div className="px-4 py-3 sm:px-6 sm:py-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
          <div>
            <h2
              id="onboarding-title"
              className="font-display text-base sm:text-lg font-bold tracking-tight text-[var(--text-primary)]"
            >
              How Key to Study Synchronizes Question Banks
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Tap any row below to preview bidirectional jump-to-question linking.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close onboarding"
            className="w-11 h-11 flex items-center justify-center border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Interactive Dual-Diagram Schematic (Stacked on phones, Side-by-side SVG on tablet/desktop) */}
        <div className="p-3.5 sm:p-6 overflow-y-auto flex-1">
          {/* Mobile Vertical Interactive Schematic */}
          <div className="md:hidden border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 space-y-2.5">
            <div>
              <p className="text-[11px] font-display font-bold text-[var(--text-primary)] mb-1.5">
                PDF Page (Top Pane)
              </p>
              <div className="border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2 space-y-1.5">
                <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-display font-semibold text-[var(--text-primary)]">
                  Section 1: Cardiovascular Physiology
                </div>
                {DEMO_ROWS.map((row) => {
                  const isSelected = activeQ === row.q;
                  return (
                    <button
                      key={row.q}
                      type="button"
                      onClick={() => setActiveQ(row.q)}
                      className={`w-full text-left px-2.5 py-2 border transition-colors cursor-pointer ${
                        isSelected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]'
                      }`}
                    >
                      <p
                        className={`text-xs font-display font-bold ${
                          isSelected ? 'text-[var(--accent)]' : 'text-[var(--text-primary)]'
                        }`}
                      >
                        {row.label}
                      </p>
                      <p className="text-[11px] text-[var(--text-secondary)] truncate">
                        {row.excerpt}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-center text-[11px] font-mono-tabular text-[var(--accent)]">
              ↕ Synced Bidirectional Link (Q{activeQ})
            </div>

            <div>
              <p className="text-[11px] font-display font-bold text-[var(--text-primary)] mb-1.5">
                Answer Key Sheet (Bottom Pane)
              </p>
              <div className="border border-[var(--border-strong)] bg-[var(--bg-canvas)]">
                <div className="px-2.5 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] font-semibold text-[var(--text-primary)]">
                  Section 1: Cardiovascular ▾
                </div>
                <div className="grid grid-cols-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] font-mono-tabular font-semibold text-[var(--text-secondary)]">
                  <span className="px-2.5 py-1 border-r border-[var(--border-subtle)]">Q. No.</span>
                  <span className="px-2.5 py-1">Ans</span>
                </div>
                {DEMO_ROWS.map((row) => {
                  const isSelected = activeQ === row.q;
                  return (
                    <button
                      key={row.q}
                      type="button"
                      onClick={() => setActiveQ(row.q)}
                      className={`w-full grid grid-cols-2 text-left border-b last:border-b-0 border-[var(--border-subtle)] text-xs font-mono-tabular cursor-pointer ${
                        isSelected
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-bold'
                          : 'bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                      }`}
                    >
                      <span className="px-2.5 py-2 border-r border-[var(--border-subtle)]">
                        {row.q}
                      </span>
                      <span className="px-2.5 py-2 font-bold">{row.ans}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Desktop / Tablet Horizontal SVG Schematic */}
          <div className="hidden md:block border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-6">
            <svg
              viewBox="0 0 760 315"
              className="w-full h-auto block select-none"
              role="img"
              aria-label="Schematic showing a PDF Page with Title, Question 1, Question 2, and Question 3 connected by arrows to a Q. No. and Ans table on the right"
            >
              <defs>
                <marker
                  id="arrow-active"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--accent)" />
                </marker>
                <marker
                  id="arrow-muted"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="5.5"
                  markerHeight="5.5"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--text-muted)" />
                </marker>
              </defs>

              {/* Diagram Column Captions */}
              <text
                x="16"
                y="22"
                fill="var(--text-primary)"
                fontSize="13"
                fontWeight="700"
                fontFamily="Plus Jakarta Sans, sans-serif"
              >
                PDF Page (Left Pane · 70%)
              </text>
              <text
                x="506"
                y="22"
                fill="var(--text-primary)"
                fontSize="13"
                fontWeight="700"
                fontFamily="Plus Jakarta Sans, sans-serif"
              >
                Page in Answer Key (Right Pane · 30%)
              </text>

              {/* Left Outer PDF Page Frame */}
              <rect
                x="16"
                y="34"
                width="360"
                height="268"
                fill="var(--bg-canvas)"
                stroke="var(--border-strong)"
                strokeWidth="1.25"
              />

              {/* Title Block inside PDF Page */}
              <rect
                x="30"
                y="46"
                width="332"
                height="34"
                fill="var(--bg-surface)"
                stroke="var(--border-subtle)"
                strokeWidth="1"
              />
              <text
                x="42"
                y="67"
                fill="var(--text-primary)"
                fontSize="12"
                fontWeight="700"
                fontFamily="Plus Jakarta Sans, sans-serif"
              >
                Title — Section 1: Cardiovascular Physiology
              </text>

              {/* Question Blocks inside PDF Page */}
              {leftBoxes.map((box, i) => {
                const demo = DEMO_ROWS[i];
                const isSelected = activeQ === box.q;
                return (
                  <g
                    key={box.q}
                    onClick={() => setActiveQ(box.q)}
                    onMouseEnter={() => setActiveQ(box.q)}
                    className="cursor-pointer"
                  >
                    <rect
                      x="30"
                      y={box.y}
                      width="332"
                      height={box.h}
                      fill={isSelected ? 'var(--accent-soft)' : 'var(--bg-canvas)'}
                      stroke={isSelected ? 'var(--accent)' : 'var(--border-subtle)'}
                      strokeWidth={isSelected ? '2' : '1'}
                    />
                    <text
                      x="42"
                      y={box.y + 22}
                      fill={isSelected ? 'var(--accent)' : 'var(--text-primary)'}
                      fontSize="12"
                      fontWeight="700"
                      fontFamily="Plus Jakarta Sans, sans-serif"
                    >
                      {demo.label}
                    </text>
                    <text
                      x="42"
                      y={box.y + 42}
                      fill="var(--text-secondary)"
                      fontSize="10.5"
                      fontFamily="DM Sans, sans-serif"
                    >
                      {demo.excerpt}
                    </text>
                  </g>
                );
              })}

              {/* Right Outer Answer Key Table Frame */}
              <rect
                x="506"
                y="34"
                width="238"
                height="268"
                fill="var(--bg-canvas)"
                stroke="var(--border-strong)"
                strokeWidth="1.25"
              />

              {/* Section dropdown schematic bar */}
              <rect
                x="506"
                y="34"
                width="238"
                height="30"
                fill="var(--bg-surface)"
                stroke="var(--border-subtle)"
                strokeWidth="1"
              />
              <text
                x="518"
                y="53"
                fill="var(--text-primary)"
                fontSize="11"
                fontWeight="600"
                fontFamily="DM Sans, sans-serif"
              >
                Section 1: Cardiovascular ▾
              </text>

              {/* Table Header: Q. No. | Ans */}
              <rect
                x="506"
                y="64"
                width="119"
                height="32"
                fill="var(--bg-surface)"
                stroke="var(--border-subtle)"
                strokeWidth="1"
              />
              <rect
                x="625"
                y="64"
                width="119"
                height="32"
                fill="var(--bg-surface)"
                stroke="var(--border-subtle)"
                strokeWidth="1"
              />
              <text
                x="522"
                y="84"
                fill="var(--text-secondary)"
                fontSize="11"
                fontWeight="600"
                fontFamily="IBM Plex Mono, monospace"
              >
                Q. No.
              </text>
              <text
                x="641"
                y="84"
                fill="var(--text-secondary)"
                fontSize="11"
                fontWeight="600"
                fontFamily="IBM Plex Mono, monospace"
              >
                Ans
              </text>

              {/* Answer Key Table Rows */}
              {rightRows.map((row) => {
                const isSelected = activeQ === row.q;
                const isMapped = row.q !== '4';
                return (
                  <g
                    key={row.q}
                    onClick={() => isMapped && setActiveQ(row.q)}
                    onMouseEnter={() => isMapped && setActiveQ(row.q)}
                    className={isMapped ? 'cursor-pointer' : ''}
                  >
                    <rect
                      x="506"
                      y={row.y}
                      width="119"
                      height={row.h}
                      fill={isSelected ? 'var(--accent-soft)' : 'var(--bg-canvas)'}
                      stroke={isSelected ? 'var(--accent)' : 'var(--border-subtle)'}
                      strokeWidth={isSelected ? '1.75' : '1'}
                    />
                    <rect
                      x="625"
                      y={row.y}
                      width="119"
                      height={row.h}
                      fill={isSelected ? 'var(--accent-soft)' : 'var(--bg-canvas)'}
                      stroke={isSelected ? 'var(--accent)' : 'var(--border-subtle)'}
                      strokeWidth={isSelected ? '1.75' : '1'}
                    />
                    <text
                      x="522"
                      y={row.y + 25}
                      fill={isSelected ? 'var(--accent)' : 'var(--text-primary)'}
                      fontSize="12"
                      fontWeight={isSelected ? '700' : '500'}
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      {row.q}
                    </text>
                    <text
                      x="641"
                      y={row.y + 25}
                      fill={isSelected ? 'var(--accent)' : 'var(--text-primary)'}
                      fontSize="12"
                      fontWeight="700"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      {row.ans}
                    </text>
                  </g>
                );
              })}

              {/* Connecting Orthogonal SVG Arrows from Answer Key rows -> PDF Question blocks */}
              {leftBoxes.map((box, idx) => {
                const rRow = rightRows[idx];
                const isSelected = activeQ === box.q;
                const elbowX = 426 + idx * 14;
                const d = `M 504 ${rRow.midY} L ${elbowX} ${rRow.midY} L ${elbowX} ${box.midY} L 366 ${box.midY}`;
                return (
                  <path
                    key={`arrow-${box.q}`}
                    d={d}
                    fill="none"
                    stroke={isSelected ? 'var(--accent)' : 'var(--text-muted)'}
                    strokeWidth={isSelected ? '2.25' : '1.15'}
                    strokeDasharray={isSelected ? undefined : '4 3'}
                    opacity={isSelected ? 1 : 0.65}
                    markerEnd={isSelected ? 'url(#arrow-active)' : 'url(#arrow-muted)'}
                  />
                );
              })}

              {/* Hard Stop indicator at bottom of right table */}
              <text
                x="518"
                y="288"
                fill="var(--text-muted)"
                fontSize="10"
                fontFamily="DM Sans, sans-serif"
              >
                Stops automatically before prose explanations
              </text>
            </svg>
          </div>

          {/* Concise Workflow & Shortcut Bullet Points */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-4 mt-4 sm:mt-6">
            <div className="border border-[var(--border-subtle)] p-3.5 sm:p-4">
              <p className="font-display text-sm font-semibold text-[var(--text-primary)]">
                01. Automatic Section Sync
              </p>
              <p className="text-xs text-[var(--text-secondary)] mt-1.5 leading-relaxed">
                Scrolling vertically through chapters updates the Answer Key panel automatically,
                ignoring multi-line explanations after each key table.
              </p>
            </div>
            <div className="border border-[var(--border-subtle)] p-3.5 sm:p-4">
              <p className="font-display text-sm font-semibold text-[var(--text-primary)]">
                02. Bidirectional Jump
              </p>
              <p className="text-xs text-[var(--text-secondary)] mt-1.5 leading-relaxed">
                Tap any answer row to jump directly to that question on the PDF with a crisp flash
                border, or tap a question marker to highlight its answer.
              </p>
            </div>
            <div className="border border-[var(--border-subtle)] p-3.5 sm:p-4">
              <p className="font-display text-sm font-semibold text-[var(--text-primary)]">
                03. Keyboard &amp; Touch Controls
              </p>
              <ul className="text-xs text-[var(--text-secondary)] mt-1.5 space-y-1 font-mono-tabular">
                <li>
                  <span className="text-[var(--text-primary)] font-semibold">J / K</span> or{' '}
                  <span className="text-[var(--text-primary)] font-semibold">↑ / ↓</span> — Step
                  questions
                </li>
                <li>
                  <span className="text-[var(--text-primary)] font-semibold">Space</span> — Hide /
                  reveal answers
                </li>
                <li>
                  <span className="text-[var(--text-primary)] font-semibold">H</span> — Toggle
                  Answer Key pane
                </li>
              </ul>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="safe-area-bottom-bar px-4 py-3 sm:px-6 sm:py-4 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="h-11 px-4 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            Skip
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-11 px-6 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] text-sm font-medium cursor-pointer"
          >
            Start Studying
          </button>
        </div>
      </div>
    </div>
  );
};
