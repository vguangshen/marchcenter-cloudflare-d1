import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';

export function Spinner() {
    return <Loader2 className="competition-spinner" size={17} strokeWidth={2.5} aria-hidden="true" />;
}

export function ProductWait({ product, progress, detail = '正在准备竞赛班级和账号…' }) {
    const [slow, setSlow] = useState(false);
    useEffect(() => {
        const timer = window.setTimeout(() => setSlow(true), 8000);
        return () => window.clearTimeout(timer);
    }, []);
    return <span className="competition-wait" role="status">
        <strong>{progress && <span>{progress}</span>}<span title={product}>{product}</span></strong>
        <span>{slow ? '仍在等待系统响应，请勿重复提交' : detail}</span>
    </span>;
}
