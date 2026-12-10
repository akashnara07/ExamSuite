import React, { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import {
  OFFICIAL_COLLEGE_LOGO_PATH,
  OFFICIAL_SRM_LOGO_PATH,
} from '../constants/assets';

interface InstitutionalCrestProps {
  variant: 'srm' | 'college';
  /** Target height in pixels; width scales automatically to preserve natural aspect ratio */
  height?: number;
  className?: string;
}

/**
 * Renders the actual uploaded official SRMIST or SRM College of Pharmacy logo.
 * Never redraws, substitutes, distorts, or recolours the official institutional assets.
 * If an asset fails to load, explicitly reports the error instead of substituting artwork.
 */
export const InstitutionalCrest: React.FC<InstitutionalCrestProps> = ({
  variant,
  height = 44,
  className = '',
}) => {
  const [loadError, setLoadError] = useState(false);

  const src = variant === 'srm' ? OFFICIAL_SRM_LOGO_PATH : OFFICIAL_COLLEGE_LOGO_PATH;

  const alt =
    variant === 'srm'
      ? 'SRM Institute of Science and Technology Official Logo'
      : 'SRM College of Pharmacy Official Logo';

  if (loadError) {
    return (
      <div
        role="alert"
        className={`inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-red-50 px-2 py-1 text-[10px] font-semibold text-red-700 shrink-0 ${className}`}
      >
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>
          {variant === 'srm' ? 'SRMIST logo failed to load' : 'SRMCOP logo failed to load'}
        </span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setLoadError(true)}
      style={{ height: `${height}px`, width: 'auto' }}
      className={`object-contain shrink-0 select-none ${className}`}
    />
  );
};
