import config from '../../site.config.json' with { type: 'json' };

export const sectionLabel = config.sectionLabel;
if (typeof sectionLabel !== 'string' || !sectionLabel || sectionLabel !== sectionLabel.trim() ||
    sectionLabel.length > 80 || /[<>\x00-\x1f\x7f]/.test(sectionLabel)) {
  throw new Error('site.config.json: sectionLabel must be 1–80 characters of plain text.');
}

// Preserve this site's original copy when using its original section name.
export const sectionText = original => sectionLabel === 'News' ? original : sectionLabel;
