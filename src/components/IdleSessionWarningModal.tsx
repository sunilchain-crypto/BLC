import React from 'react';
import { Clock, ShieldAlert } from 'lucide-react';

interface IdleSessionWarningModalProps {
  isOpen: boolean;
  remainingSeconds: number;
  isStaff: boolean;
  timeoutMinutes: number;
  isRefreshing: boolean;
  onStaySignedIn: () => void;
  onSignOutNow: () => void;
}

export const IdleSessionWarningModal: React.FC<IdleSessionWarningModalProps> = ({
  isOpen,
  remainingSeconds,
  isStaff,
  timeoutMinutes,
  isRefreshing,
  onStaySignedIn,
  onSignOutNow
}) => {
  if (!isOpen) return null;

  const safeSeconds = Math.max(0, remainingSeconds);
  const mins = Math.floor(safeSeconds / 60);
  const secs = safeSeconds % 60;
  const formattedCountdown = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="idle-session-modal-title"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-[#16120E]/75 backdrop-blur-sm p-4"
    >
      <div className="w-full max-w-md bg-[#FAF7F2] text-[#221C16] rounded-xl border border-[#221C16]/15 shadow-2xl overflow-hidden">
        <div className="px-6 py-5 border-b border-[#221C16]/10 bg-white">
          <div className="text-[11px] font-mono uppercase tracking-widest text-[#8B4513] flex items-center gap-1.5">
            {isStaff ? (
              <ShieldAlert className="w-3.5 h-3.5 text-[#8B4513]" />
            ) : (
              <Clock className="w-3.5 h-3.5 text-[#C5A059]" />
            )}
            <span>
              {isStaff ? 'Staff & Admin Console' : 'Patron Account'} · {timeoutMinutes}m Idle Policy
            </span>
          </div>
          <h2 id="idle-session-modal-title" className="font-display text-2xl font-bold text-[#16120E] mt-1.5">
            Session Expiring Soon
          </h2>
        </div>

        <div className="p-6 space-y-5">
          <p className="text-sm text-[#5C4D3E] leading-relaxed">
            {isStaff
              ? 'Your administrative session has been inactive and will be signed out automatically to safeguard store operations, inventory records, and patron data.'
              : 'You have been inactive for a while. For your account security, we will sign you out automatically once the timer ends.'}
          </p>

          <div className="p-4 bg-white rounded-lg border border-[#221C16]/10 flex items-center justify-between">
            <div>
              <div className="text-[11px] font-mono uppercase tracking-wider text-[#5C4D3E]">
                Automatic Sign-Out In
              </div>
              <div className="text-xs text-[#5C4D3E] mt-0.5">
                Select &ldquo;Stay Signed In&rdquo; to continue uninterrupted.
              </div>
            </div>
            <div className="font-mono text-2xl font-bold tabular-nums text-[#8B4513] pl-4">
              {formattedCountdown}
            </div>
          </div>

          {!isStaff && (
            <div className="text-xs text-[#5C4D3E] border-t border-[#221C16]/10 pt-3">
              Your Atelier Bag items will remain saved on this device even if your session signs out.
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
            <button
              type="button"
              disabled={isRefreshing}
              onClick={onStaySignedIn}
              className="flex-1 py-2.5 px-4 text-xs font-semibold uppercase tracking-wider bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22] transition-colors disabled:opacity-60"
            >
              {isRefreshing ? 'Extending Session...' : 'Stay Signed In'}
            </button>
            <button
              type="button"
              disabled={isRefreshing}
              onClick={onSignOutNow}
              className="py-2.5 px-4 text-xs font-semibold uppercase tracking-wider bg-white text-[#16120E] border border-[#221C16]/20 rounded hover:bg-[#EBE4D5] transition-colors disabled:opacity-60"
            >
              Sign Out Now
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
