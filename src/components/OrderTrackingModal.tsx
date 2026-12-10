import React, { useState } from 'react';
import {
  X,
  Truck,
  Search,
  CheckCircle2,
  Clock,
  Package,
  ExternalLink,
  Copy,
  Check,
  AlertTriangle,
  Sparkles,
  Loader2,
  MapPin
} from 'lucide-react';

interface OrderTrackingModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialEmail?: string;
}

interface TrackingMilestone {
  key: string;
  label: string;
  description: string;
  completed: boolean;
  active: boolean;
  timestamp?: string;
}

interface TrackingResult {
  orderNumber: string;
  patronFirstName: string;
  status: string;
  courierStatus: string;
  courierPartner: string;
  awbNumber: string | null;
  trackingUrl: string | null;
  destinationCity: string;
  destinationState: string;
  createdAt: string;
  updatedAt: string;
  deliveredAt: string | null;
  totalAmount: number;
  isCancelled: boolean;
  isReturned: boolean;
  items: Array<{
    productId: string;
    productName: string;
    colorName?: string;
    quantity: number;
    hasMonogram: boolean;
  }>;
  milestones: TrackingMilestone[];
}

export const OrderTrackingModal: React.FC<OrderTrackingModalProps> = ({
  isOpen,
  onClose,
  initialEmail
}) => {
  const [orderNumber, setOrderNumber] = useState('');
  const [contact, setContact] = useState(initialEmail || '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tracking, setTracking] = useState<TrackingResult | null>(null);
  const [awbCopied, setAwbCopied] = useState(false);

  if (!isOpen) return null;

  const handleTrackSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!orderNumber.trim() || !contact.trim()) {
      setError('Please enter both your Order Number and the Email or Mobile Number used at checkout.');
      return;
    }

    setLoading(true);
    setError(null);
    setTracking(null);
    try {
      const res = await fetch('/api/orders/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderNumber: orderNumber.trim(),
          contact: contact.trim()
        })
      });
      const data = await res.json();
      if (!res.ok || !data?.tracking) {
        setError(
          data?.error ||
            'We could not find an order matching those details. Please double-check your Order Number and Email or Phone.'
        );
      } else {
        setTracking(data.tracking);
      }
    } catch {
      setError('Network error while checking order status. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleCopyAwb = async (awb: string) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(awb);
      }
      setAwbCopied(true);
      window.setTimeout(() => setAwbCopied(false), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-[#16120E]/75 backdrop-blur-sm animate-fadeIn"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-[#FAF7F2] rounded-xl border border-[#221C16]/15 shadow-2xl text-[#221C16]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bg-[#16120E] text-[#FAF7F2] px-6 py-5 flex items-center justify-between border-b border-[#C5A059]/25">
          <div>
            <div className="text-[10px] font-mono uppercase tracking-[0.2em] text-[#C5A059] flex items-center gap-1.5">
              <Truck className="w-3.5 h-3.5" />
              <span>Live Atelier Dispatch Tracker</span>
            </div>
            <h2 className="font-display text-xl sm:text-2xl font-bold mt-0.5">
              Track Your Order
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close order tracker"
            className="p-2 rounded-full text-[#EBE4D5]/80 hover:text-white hover:bg-white/10 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-6">
          <form onSubmit={handleTrackSubmit} className="space-y-3.5 bg-white p-4 sm:p-5 rounded-xl border border-[#221C16]/10 shadow-xs">
            <p className="text-xs text-[#5C4D3E]">
              Enter your Bharatvarsh Order Number and the email address or 10-digit mobile number used at checkout — no sign-in required.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-mono uppercase tracking-wider text-[#5C4D3E] mb-1">
                  Order Number
                </label>
                <input
                  type="text"
                  required
                  value={orderNumber}
                  onChange={(e) => setOrderNumber(e.target.value.toUpperCase())}
                  placeholder="e.g. BVL-2026-0001"
                  className="w-full px-3.5 py-2.5 text-xs font-mono uppercase bg-[#FAF7F2] border border-[#221C16]/20 rounded-lg focus:outline-none focus:border-[#8B4513]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-mono uppercase tracking-wider text-[#5C4D3E] mb-1">
                  Email or 10-Digit Mobile
                </label>
                <input
                  type="text"
                  required
                  value={contact}
                  onChange={(e) => setContact(e.target.value)}
                  placeholder="patron@email.com or 98XXXXXXXX"
                  className="w-full px-3.5 py-2.5 text-xs bg-[#FAF7F2] border border-[#221C16]/20 rounded-lg focus:outline-none focus:border-[#8B4513]"
                />
              </div>
            </div>

            {error && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-5 bg-[#221C16] hover:bg-[#342B22] text-[#FAF7F2] text-xs font-mono font-semibold uppercase tracking-wider rounded-lg transition-colors disabled:opacity-60 flex items-center justify-center gap-2"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Looking Up Consignment...</span>
                </>
              ) : (
                <>
                  <Search className="w-4 h-4 text-[#C5A059]" />
                  <span>Check Live Order Status</span>
                </>
              )}
            </button>
          </form>

          {tracking && (
            <div className="space-y-5 animate-fadeIn">
              {/* Order Summary Banner */}
              <div className="bg-white rounded-xl border border-[#221C16]/10 p-4 sm:p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="text-[11px] font-mono uppercase tracking-wider text-[#8B4513]">
                      Order {tracking.orderNumber} · For {tracking.patronFirstName}
                    </div>
                    <div className="flex items-center gap-2 mt-1">
                      <span className="font-display text-lg font-bold text-[#16120E]">
                        {tracking.status.replace(/_/g, ' ')}
                      </span>
                      {(tracking.destinationCity || tracking.destinationState) && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-[#5C4D3E]">
                          <MapPin className="w-3 h-3 text-[#8B4513]" />
                          {[tracking.destinationCity, tracking.destinationState].filter(Boolean).join(', ')}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] font-mono text-[#5C4D3E]">
                      Placed{' '}
                      {new Date(tracking.createdAt).toLocaleDateString('en-IN', {
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric'
                      })}
                    </div>
                    <div className="font-mono text-sm font-bold text-[#16120E]">
                      ₹{Number(tracking.totalAmount || 0).toLocaleString('en-IN')}
                    </div>
                  </div>
                </div>

                {tracking.isCancelled && (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
                    This order has been cancelled. If you need assistance or a GST credit note copy, please contact our atelier concierge.
                  </div>
                )}
                {tracking.isReturned && (
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                    Return / RMA processing is active for this order. Our Pune team will update you via email & WhatsApp.
                  </div>
                )}

                {/* Courier AWB Card */}
                {tracking.awbNumber && (
                  <div className="p-3.5 rounded-lg bg-[#FAF7F2] border border-[#C5A059]/35 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-[10px] font-mono uppercase tracking-wider text-[#8B4513]">
                        Courier Logistics · {tracking.courierPartner}
                      </div>
                      <div className="font-mono text-sm font-bold text-[#16120E] mt-0.5 flex items-center gap-2">
                        <span>AWB: {tracking.awbNumber}</span>
                        <button
                          type="button"
                          onClick={() => handleCopyAwb(tracking.awbNumber!)}
                          className="p-1 rounded hover:bg-[#EBE4D5] text-[#5C4D3E]"
                          title="Copy AWB number"
                        >
                          {awbCopied ? (
                            <Check className="w-3.5 h-3.5 text-emerald-700" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                    {tracking.trackingUrl && (
                      <a
                        href={tracking.trackingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-3.5 py-2 bg-[#221C16] hover:bg-[#342B22] text-[#FAF7F2] text-xs font-mono font-semibold uppercase tracking-wider rounded-lg transition-colors inline-flex items-center gap-1.5"
                      >
                        <span>Track on {tracking.courierPartner}</span>
                        <ExternalLink className="w-3.5 h-3.5 text-[#C5A059]" />
                      </a>
                    )}
                  </div>
                )}
              </div>

              {/* 4-Step Milestone Timeline */}
              <div className="bg-white rounded-xl border border-[#221C16]/10 p-5">
                <h3 className="text-xs font-mono uppercase tracking-widest text-[#8B4513] mb-4">
                  Atelier-to-Doorstep Milestones
                </h3>
                <ol className="space-y-4">
                  {tracking.milestones.map((step, idx) => {
                    const isLast = idx === tracking.milestones.length - 1;
                    return (
                      <li key={step.key} className="relative flex items-start gap-3.5">
                        {!isLast && (
                          <span
                            aria-hidden="true"
                            className={`absolute left-[13px] top-7 bottom-[-18px] w-0.5 ${
                              step.completed ? 'bg-[#1B332A]' : 'bg-[#221C16]/15'
                            }`}
                          />
                        )}
                        <div
                          className={`relative z-10 w-7 h-7 rounded-full flex items-center justify-center shrink-0 border ${
                            step.completed
                              ? 'bg-[#1B332A] border-[#1B332A] text-[#FAF7F2]'
                              : step.active
                              ? 'bg-[#C5A059] border-[#C5A059] text-[#16120E]'
                              : 'bg-[#FAF7F2] border-[#221C16]/20 text-[#5C4D3E]'
                          }`}
                        >
                          {step.completed ? (
                            <CheckCircle2 className="w-4 h-4" />
                          ) : (
                            <Clock className="w-3.5 h-3.5" />
                          )}
                        </div>
                        <div className="flex-1 pb-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span
                              className={`text-sm font-semibold ${
                                step.completed || step.active ? 'text-[#16120E]' : 'text-[#5C4D3E]'
                              }`}
                            >
                              {step.label}
                            </span>
                            {step.timestamp && (step.completed || step.active) && (
                              <span className="text-[11px] font-mono text-[#5C4D3E]">
                                {new Date(step.timestamp).toLocaleDateString('en-IN', {
                                  day: '2-digit',
                                  month: 'short',
                                  year: 'numeric'
                                })}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[#5C4D3E] mt-0.5 leading-relaxed">
                            {step.description}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>

              {/* Commissioned Items List */}
              <div className="bg-white rounded-xl border border-[#221C16]/10 p-4 sm:p-5">
                <div className="text-xs font-mono uppercase tracking-widest text-[#8B4513] mb-3 flex items-center gap-1.5">
                  <Package className="w-3.5 h-3.5" />
                  <span>Commissioned Pieces ({tracking.items.length})</span>
                </div>
                <div className="divide-y divide-[#221C16]/10">
                  {tracking.items.map((item, idx) => (
                    <div key={`${item.productId}-${idx}`} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                      <div>
                        <span className="font-semibold text-[#16120E]">{item.productName}</span>
                        {item.colorName && (
                          <span className="ml-1.5 text-[#8B4513] font-mono text-[11px]">
                            [{item.colorName}]
                          </span>
                        )}
                        {item.hasMonogram && (
                          <span className="ml-2 inline-flex items-center gap-1 text-[10px] font-mono uppercase text-[#8B4513] bg-[#FAF7F2] border border-[#C5A059]/35 px-1.5 py-0.5 rounded">
                            <Sparkles className="w-2.5 h-2.5" />
                            Monogrammed
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-[#5C4D3E] shrink-0">Qty {item.quantity}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
