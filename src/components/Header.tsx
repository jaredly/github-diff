import type {PRInfo} from '../types';

interface HeaderProps {
    prInfo: PRInfo | null;
    onClearSession?: () => void;
}

export default function Header({prInfo, onClearSession}: HeaderProps) {
    if (!prInfo) return null;

    return (
        <header className="navbar bg-base-200 shadow-lg sticky top-0 z-50">
            <div className="container mx-auto max-w-7xl">
                <div className="flex-1">
                    <div className="flex flex-col">
                        <h1 className="text-lg font-bold">
                            {prInfo.owner}/{prInfo.repo} #{prInfo.number}
                        </h1>
                        <p className="text-sm text-base-content/70 truncate max-w-xl">{prInfo.title}</p>
                    </div>
                </div>
                <div className="flex-none gap-2">
                    <div className="badge badge-outline">{prInfo.state}</div>
                    {onClearSession && (
                        <button className="btn btn-sm btn-ghost" onClick={onClearSession}>
                            Restart with another PR
                        </button>
                    )}
                    <a href={prInfo.url} target="_blank" rel="noopener noreferrer" className="btn btn-sm btn-primary">
                        View on GitHub
                    </a>
                </div>
            </div>
        </header>
    );
}
