import React from 'react';

// 祥云: a curl of auspicious cloud for the 国潮 corners.
function CloudMotif({ className }) {
    return (
        <svg className={className} viewBox="0 0 64 40" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
            <path d="M6 30c-4 0-5-6-1-7 0-6 8-8 11-3 2-6 12-7 15-1 4-3 11-1 11 5 5 0 7 6 2 7H6Z" />
            <path d="M16 20c0-4 6-5 7-1M31 19c1-3 5-3 6 0" />
            <path d="M44 24c4-1 6 2 4 4M52 13c3-3 9 0 7 5-1 3-5 3-6 0 0-2 3-2 3 0" />
        </svg>
    );
}

/**
 * The extra pieces some card styles draw on top of (or behind) the card's
 * surface: frames, light effects, stamps and sprites. ContestCard and the
 * style picker's preview both render it inside the card, so the dashboard
 * and the preview always match. Purely decorative and never interactive.
 */
export default function CardStyleDecor({ styleKey }) {
    switch (styleKey) {
        case 'cyber':
            return (
                <span className="card-decor card-decor--cyber" aria-hidden="true">
                    <span className="cy-glow"><span className="cy-frame" /></span>
                    <span className="cy-fx"><span className="cy-scan" /></span>
                    <span className="cy-hazard" />
                    <span className="cy-bracket cy-bracket--tr" />
                    <span className="cy-bracket cy-bracket--bl" />
                    <span className="cy-code">SYS.07 // ONLINE</span>
                </span>
            );
        case 'aurora':
            return (
                <span className="card-decor card-decor--aurora" aria-hidden="true">
                    <span className="au-sky">
                        <span className="au-band au-band--a" />
                        <span className="au-band au-band--b" />
                        <span className="au-band au-band--c" />
                        <span className="au-stars" />
                        <span className="au-ridge" />
                    </span>
                </span>
            );
        case 'holo':
            return (
                <span className="card-decor card-decor--holo" aria-hidden="true">
                    <span className="ho-clip">
                        <span className="ho-foil" />
                        <span className="ho-glitter" />
                        <span className="ho-shine" />
                    </span>
                </span>
            );
        case 'guochao':
            return (
                <span className="card-decor card-decor--guochao" aria-hidden="true">
                    <span className="gc-frame" />
                    <CloudMotif className="gc-cloud gc-cloud--tr" />
                    <CloudMotif className="gc-cloud gc-cloud--bl" />
                    <span className="gc-seal">赛</span>
                </span>
            );
        case 'pixel':
            return (
                <span className="card-decor card-decor--pixel" aria-hidden="true">
                    <span className="px-shadow" />
                    <span className="px-frame" />
                    <span className="px-star" />
                </span>
            );
        case 'gradient':
            return (
                <span className="card-decor card-decor--gradient" aria-hidden="true">
                    <span className="gr-clip">
                        <span className="gr-blob gr-blob--a" />
                        <span className="gr-blob gr-blob--b" />
                        <span className="gr-blob gr-blob--c" />
                        <span className="gr-gloss" />
                    </span>
                </span>
            );
        case 'ticket':
            return (
                <span className="card-decor card-decor--ticket" aria-hidden="true">
                    <span className="tk-holes" />
                    <span className="tk-stamp"><span>ADMIT · 入场</span></span>
                </span>
            );
        default:
            return null;
    }
}
