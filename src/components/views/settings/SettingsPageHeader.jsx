import React from 'react';

/**
 * Shared title row for every 系统管理 page: accent icon chip, one title size,
 * a one-line description and an optional action area on the right.
 */
export default function SettingsPageHeader({ icon: Icon, title, titleId, badge, description, actions }) {
    return (
        <header className="settings-page-header">
            <div className="settings-page-header__main">
                {Icon && <span className="settings-page-header__icon" aria-hidden="true"><Icon className="h-5 w-5" /></span>}
                <div className="min-w-0">
                    <h1 id={titleId} className="settings-page-header__title">
                        {title}
                        {badge && <span className="settings-page-header__badge">{badge}</span>}
                    </h1>
                    {description && <div className="settings-page-header__desc">{description}</div>}
                </div>
            </div>
            {actions && <div className="settings-page-header__actions">{actions}</div>}
        </header>
    );
}
