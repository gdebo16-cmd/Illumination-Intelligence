// features/eos/components/PartView.tsx - draws one part as a plain sketch of itself (a "wireframe"):
// a box where the input goes, a pill for a button. None of it works; it only shows what will be there.
// Everything is a <span>, so a part can sit inside a <button> (the thing you tap to select it).

import { partType, type Part } from '../config';

const FIELD_HINT: Record<string, string> = { email: 'name@example.com', password: '••••••••', search: 'Search…', phone: '555 0100', url: 'https://', long: '' };

export default function PartView({ part }: { part: Part }) {
  const label = part.label || partType(part.type).name;
  switch (part.type) {
    case 'text':
      return (
        <span className="eos-w eos-w-input">
          <span className="eos-w-label">{label}</span>
          <span className={`eos-w-field ${part.inputType === 'long' ? 'is-long' : ''}`}>{part.placeholder || FIELD_HINT[part.inputType] || ''}</span>
        </span>
      );
    case 'number':
      return (
        <span className="eos-w eos-w-input">
          <span className="eos-w-label">{label}</span>
          <span className="eos-w-field">{part.placeholder || '0'}<span className="eos-w-mark">▴▾</span></span>
        </span>
      );
    case 'date':
      return (
        <span className="eos-w eos-w-input">
          <span className="eos-w-label">{label}</span>
          <span className="eos-w-field">mm / dd / yyyy<span className="eos-w-mark">▦</span></span>
        </span>
      );
    case 'dropdown':
      return (
        <span className="eos-w eos-w-input">
          <span className="eos-w-label">{label}</span>
          <span className="eos-w-field">{part.placeholder || 'Select…'}<span className="eos-w-mark">▾</span></span>
        </span>
      );
    case 'checkbox':
      return (
        <span className="eos-w eos-w-line">
          <span className="eos-w-box" />
          <span className="eos-w-text">{label}</span>
        </span>
      );
    case 'toggle':
      return (
        <span className="eos-w eos-w-line">
          <span className="eos-w-text">{label}</span>
          <span className="eos-w-switch" />
        </span>
      );
    case 'button':
      return (
        <span className="eos-w eos-w-button">
          <span className="eos-w-text">{label}</span>
        </span>
      );
    case 'menu':
      return (
        <span className="eos-w eos-w-menu">
          <span className="eos-w-text">{label}</span>
        </span>
      );
    case 'table':
      return (
        <span className="eos-w eos-w-block">
          <span className="eos-w-label">{label}</span>
          <span className="eos-w-table" />
        </span>
      );
    case 'card':
      return (
        <span className="eos-w eos-w-card">
          <span className="eos-w-text">{label}</span>
          <span className="eos-w-lines" />
        </span>
      );
    case 'picture':
      return (
        <span className="eos-w eos-w-picture">
          <span className="eos-w-text">{label}</span>
        </span>
      );
  }
}
