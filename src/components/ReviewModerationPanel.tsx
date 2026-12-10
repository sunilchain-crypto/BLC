import React, { useState, useEffect, useCallback } from 'react';
import {
  Star,
  CheckCircle2,
  XCircle,
  Clock,
  RefreshCw,
  ShieldCheck,
  Loader2,
  X
} from 'lucide-react';
import { ProductReview, ProductReviewStatus } from '../types/index.ts';

interface ReviewModerationPanelProps {
  authToken?: string;
}

export const ReviewModerationPanel: React.FC<ReviewModerationPanelProps> = ({ authToken }) => {
  const [statusFilter, setStatusFilter] = useState<'ALL' | ProductReviewStatus>('PENDING');
  const [reviews, setReviews] = useState<ProductReview[]>([]);
  const [counts, setCounts] = useState({ all: 0, pending: 0, approved: 0, rejected: 0 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notesById, setNotesById] = useState<Record<string, string>>({});
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const loadReviews = useCallback(async () => {
    if (!authToken) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/reviews?status=${encodeURIComponent(statusFilter)}`, {
        headers: { Authorization: `Bearer ${authToken}` }
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error || 'Failed to load patron reviews.');
      } else {
        setReviews(Array.isArray(data.reviews) ? data.reviews : []);
        if (data.counts) setCounts(data.counts);
      }
    } catch {
      setError('Network error while loading patron reviews.');
    } finally {
      setLoading(false);
    }
  }, [authToken, statusFilter]);

  useEffect(() => {
    loadReviews();
  }, [loadReviews]);

  const handleModerate = async (reviewId: string, nextStatus: 'APPROVED' | 'REJECTED') => {
    if (!authToken) return;
    setBusyId(reviewId);
    setError(null);
    try {
      const res = await fetch(`/api/admin/reviews/${encodeURIComponent(reviewId)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          status: nextStatus,
          moderationNote: notesById[reviewId]?.trim() || undefined
        })
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error || 'Could not update review status.');
      } else {
        await loadReviews();
      }
    } catch {
      setError('Network error while moderating review.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#221C16]/10">
        <div>
          <div className="text-[11px] font-mono uppercase tracking-widest text-[#8B4513] flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Storefront Trust &amp; Patina Moderation</span>
          </div>
          <h3 className="font-display text-xl font-bold text-[#16120E] mt-0.5">
            Verified Patron Reviews
          </h3>
          <p className="text-xs text-[#5C4D3E] mt-0.5">
            Every submission below is cryptographically verified against a delivered order. Approve to publish on product cards and detail modals.
          </p>
        </div>

        <button
          type="button"
          onClick={loadReviews}
          disabled={loading}
          className="px-3.5 py-2 rounded-lg border border-[#221C16]/20 bg-white hover:bg-[#FAF7F2] text-xs font-medium text-[#221C16] flex items-center gap-1.5 self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Status Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { id: 'PENDING', label: `Pending Review (${counts.pending})` },
            { id: 'APPROVED', label: `Published (${counts.approved})` },
            { id: 'REJECTED', label: `Rejected (${counts.rejected})` },
            { id: 'ALL', label: `All (${counts.all})` }
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setStatusFilter(tab.id)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-mono font-semibold transition-colors border ${
              statusFilter === tab.id
                ? 'bg-[#221C16] text-[#FAF7F2] border-[#221C16]'
                : 'bg-white text-[#5C4D3E] border-[#221C16]/15 hover:border-[#8B4513]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
          {error}
        </div>
      )}

      {loading && reviews.length === 0 ? (
        <div className="p-8 bg-white rounded-xl border border-[#221C16]/10 text-center text-xs text-[#5C4D3E]">
          Loading patron reviews...
        </div>
      ) : reviews.length === 0 ? (
        <div className="p-8 bg-white rounded-xl border border-[#221C16]/10 text-center space-y-1.5">
          <div className="text-sm font-semibold text-[#16120E]">
            No reviews in this queue.
          </div>
          <p className="text-xs text-[#5C4D3E]">
            {statusFilter === 'PENDING'
              ? 'All submitted verified patron reviews have been moderated.'
              : 'No patron reviews match this filter yet.'}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {reviews.map((rev) => {
            const isBusy = busyId === rev.id;
            return (
              <div
                key={rev.id}
                className="bg-white rounded-xl border border-[#221C16]/10 p-5 shadow-xs space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm text-[#16120E]">{rev.productName}</span>
                      <span className="text-[11px] font-mono text-[#5C4D3E]">({rev.sku})</span>
                      {rev.colorName && (
                        <span className="px-2 py-0.5 rounded bg-[#FAF7F2] border border-[#221C16]/10 text-[10px] font-mono text-[#8B4513]">
                          {rev.colorName}
                        </span>
                      )}
                      {rev.patinaAgeLabel && (
                        <span className="px-2 py-0.5 rounded bg-[#EBE4D5]/70 text-[10px] font-mono text-[#8B4513]">
                          {rev.patinaAgeLabel}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-[#5C4D3E] mt-1 flex flex-wrap items-center gap-2">
                      <span className="font-medium text-[#16120E]">{rev.customerName}</span>
                      <span>·</span>
                      <span className="font-mono text-[11px]">Order {rev.orderNumber}</span>
                      <span>·</span>
                      <span className="font-mono text-[11px]">
                        {new Date(rev.createdAt).toLocaleDateString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric'
                        })}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-0.5">
                      {[1, 2, 3, 4, 5].map((s) => (
                        <Star
                          key={s}
                          className={`w-3.5 h-3.5 ${
                            s <= rev.rating ? 'text-[#C5A059] fill-[#C5A059]' : 'text-[#221C16]/15'
                          }`}
                        />
                      ))}
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded text-[10px] font-mono font-bold uppercase tracking-wider ${
                        rev.status === 'APPROVED'
                          ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                          : rev.status === 'REJECTED'
                          ? 'bg-red-50 text-red-800 border border-red-200'
                          : 'bg-amber-50 text-amber-800 border border-amber-200'
                      }`}
                    >
                      {rev.status === 'APPROVED' ? (
                        <CheckCircle2 className="w-3 h-3" />
                      ) : rev.status === 'REJECTED' ? (
                        <XCircle className="w-3 h-3" />
                      ) : (
                        <Clock className="w-3 h-3" />
                      )}
                      {rev.status}
                    </span>
                  </div>
                </div>

                <div className="p-3.5 rounded-lg bg-[#FAF7F2] border border-[#221C16]/10 space-y-1.5">
                  <div className="text-sm font-semibold text-[#16120E]">{rev.title}</div>
                  <p className="text-xs text-[#4A3E31] leading-relaxed whitespace-pre-line">
                    {rev.comment}
                  </p>
                  {Array.isArray(rev.photoUrls) && rev.photoUrls.length > 0 && (
                    <div className="flex items-center gap-2 pt-2">
                      {rev.photoUrls.map((url, idx) => (
                        <button
                          key={url}
                          type="button"
                          onClick={() => setLightboxUrl(url)}
                          className="w-16 h-16 rounded-lg overflow-hidden border border-[#221C16]/15 hover:border-[#8B4513]"
                        >
                          <img src={url} alt={`Patina ${idx + 1}`} className="w-full h-full object-cover" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {rev.moderatedBy && (
                  <div className="text-[11px] font-mono text-[#5C4D3E]">
                    Last moderated by {rev.moderatedBy}
                    {rev.moderationNote ? ` — "${rev.moderationNote}"` : ''}
                  </div>
                )}

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                  <input
                    type="text"
                    value={notesById[rev.id] ?? rev.moderationNote ?? ''}
                    onChange={(e) =>
                      setNotesById((prev) => ({ ...prev, [rev.id]: e.target.value }))
                    }
                    placeholder="Optional internal moderation note..."
                    className="flex-1 px-3 py-1.5 text-xs bg-[#FAF7F2] border border-[#221C16]/15 rounded-lg focus:outline-none focus:border-[#8B4513]"
                  />

                  <div className="flex items-center gap-2 shrink-0">
                    {rev.status !== 'APPROVED' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleModerate(rev.id, 'APPROVED')}
                        className="px-3.5 py-1.5 rounded-lg bg-[#1B332A] hover:bg-[#26473B] text-[#FAF7F2] text-xs font-mono font-semibold uppercase tracking-wider flex items-center gap-1.5 disabled:opacity-60"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5 text-[#C5A059]" />
                        )}
                        <span>Approve &amp; Publish</span>
                      </button>
                    )}
                    {rev.status !== 'REJECTED' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleModerate(rev.id, 'REJECTED')}
                        className="px-3.5 py-1.5 rounded-lg bg-white hover:bg-red-50 text-red-800 border border-red-200 text-xs font-mono font-semibold uppercase tracking-wider flex items-center gap-1.5 disabled:opacity-60"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Reject</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 z-50 bg-[#16120E]/85 flex items-center justify-center p-4"
        >
          <div className="relative max-w-2xl max-h-[85vh]" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setLightboxUrl(null)}
              className="absolute -top-3 -right-3 p-1.5 rounded-full bg-white text-[#16120E] shadow-lg"
            >
              <X className="w-4 h-4" />
            </button>
            <img
              src={lightboxUrl}
              alt="Patina photo full preview"
              className="max-w-full max-h-[80vh] rounded-lg border border-[#C5A059]/30 shadow-2xl object-contain"
            />
          </div>
        </div>
      )}
    </div>
  );
};
