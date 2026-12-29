import React from 'react';
import { ShieldCheck, Award, CheckCircle2, AlertTriangle } from 'lucide-react';

interface VerificationBadgesProps {
  isVerifiedFarm?: boolean;
  isAdminReviewedProduct?: boolean;
  hasVerifiedCertification?: boolean;
  certificationClaim?: string;
  compact?: boolean;
}

/**
 * Renders DISTINCT verification states so customers never confuse
 * a Verified Farm with an Admin-Reviewed Product or a Verified Certification.
 */
export const VerificationBadges: React.FC<VerificationBadgesProps> = ({
  isVerifiedFarm = false,
  isAdminReviewedProduct = false,
  hasVerifiedCertification = false,
  certificationClaim,
  compact = false,
}) => {
  const cls = compact ? 'px-2 py-0.5 text-[10px] gap-1' : 'px-2.5 py-1 text-[11px] gap-1.5';
  const iconCls = compact ? 'w-3 h-3' : 'w-3.5 h-3.5';

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {isVerifiedFarm && (
        <span
          className={`inline-flex items-center rounded-md border font-mono font-semibold bg-emerald-500/15 text-emerald-300 border-emerald-500/40 ${cls}`}
          title="Farm identity and documents verified by AgriOne Admin"
        >
          <ShieldCheck className={iconCls} />
          <span>VERIFIED FARM</span>
        </span>
      )}

      {isAdminReviewedProduct && (
        <span
          className={`inline-flex items-center rounded-md border font-mono font-semibold bg-teal-500/15 text-teal-300 border-teal-500/40 ${cls}`}
          title="Product listing reviewed and approved by AgriOne Admin"
        >
          <CheckCircle2 className={iconCls} />
          <span>ADMIN REVIEWED</span>
        </span>
      )}

      {hasVerifiedCertification ? (
        <span
          className={`inline-flex items-center rounded-md border font-mono font-semibold bg-lime-500/15 text-lime-300 border-lime-500/40 ${cls}`}
          title="Product certification document independently verified and active"
        >
          <Award className={iconCls} />
          <span>CERTIFIED</span>
        </span>
      ) : certificationClaim ? (
        <span
          className={`inline-flex items-center rounded-md border font-mono font-medium bg-amber-500/10 text-amber-300/90 border-amber-500/30 ${cls}`}
          title="Certification claim submitted by farmer — not yet verified by admin"
        >
          <AlertTriangle className={iconCls} />
          <span>UNVERIFIED CLAIM</span>
        </span>
      ) : null}
    </div>
  );
};
