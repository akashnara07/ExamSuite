/**
 * Official institutional media assets uploaded for SRMCOP ExamSuite.
 * Referenced directly by their local public paths without substitution or redrawing.
 */

export const OFFICIAL_SRM_LOGO_PATH =
  '/assets/aistudio/srm-institute-of-science-and-technology-vector-logo-removebg-preview-removebg-preview_33a5200c.png';

export const OFFICIAL_COLLEGE_LOGO_PATH =
  '/assets/aistudio/Pharmacy_logo__1_-removebg-preview_caf3800b.png';

/**
 * Approved fixed institutional paper identity used across question paper preview and PDF export.
 * Decoupled from any editable branding form so official letterhead and footers remain consistent.
 */
export const INSTITUTIONAL_PAPER_IDENTITY = Object.freeze({
  institutionName: 'SRM COLLEGE OF PHARMACY',
  universityName: 'SRM INSTITUTE OF SCIENCE AND TECHNOLOGY',
  campusShort: 'KATTANKULATHUR',
  campusLocation: 'Kattankulathur – 603 203, Chengalpattu District, Tamil Nadu',
  footerLeftText: 'SRM College of Pharmacy · SRMIST',
  footerRightText: 'Confidential — Internal Sessional Assessment',
});

export const ATTACHED_LOCF_PDF_PATH =
  '/assets/aistudio/Medicine_and_Health_Sciences_Pharmacy_B.Pharm._Pharmacy_NEP_Report__3__e84e180f.pdf';

export const ATTACHED_LOCF_PDF_FILENAME =
  'Medicine and Health Sciences_Pharmacy_B.Pharm._Pharmacy_NEP_Report (3).pdf';

export interface LoadedImageAsset {
  dataUrl: string;
  width: number;
  height: number;
  aspectRatio: number;
}

const imageCache = new Map<string, Promise<LoadedImageAsset>>();

/**
 * Loads an image URL or data URL into a PNG/JPEG data URL with its exact natural dimensions
 * so PDF generation preserves original aspect ratio, proportions, and transparency.
 */
export function loadImageAsset(src: string): Promise<LoadedImageAsset> {
  const cached = imageCache.get(src);
  if (cached) return cached;

  const promise = new Promise<LoadedImageAsset>((resolve, reject) => {
    const resolveDimensions = (dataUrl: string) => {
      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth || 1;
        const h = img.naturalHeight || 1;
        resolve({
          dataUrl,
          width: w,
          height: h,
          aspectRatio: w / h,
        });
      };
      img.onerror = () => reject(new Error(`Unable to decode official logo image: ${src}`));
      img.src = dataUrl;
    };

    if (src.startsWith('data:')) {
      resolveDimensions(src);
      return;
    }

    fetch(src)
      .then((res) => {
        if (!res.ok) {
          throw new Error(`Failed to fetch official logo (${res.status}): ${src}`);
        }
        return res.blob();
      })
      .then((blob) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          if (typeof reader.result === 'string') {
            resolveDimensions(reader.result);
          } else {
            reject(new Error(`Could not read official logo binary data: ${src}`));
          }
        };
        reader.onerror = () => reject(new Error(`FileReader error for logo: ${src}`));
        reader.readAsDataURL(blob);
      })
      .catch(reject);
  });

  imageCache.set(src, promise);
  return promise;
}
