export type AppTab = 'today' | 'puzzles' | 'spar' | 'library';

interface BottomTabsProps {
  active: AppTab;
  onChange: (tab: AppTab) => void;
}

const tabs: { id: AppTab; label: string; mark: string }[] = [
  { id: 'today', label: 'Today', mark: '01' },
  { id: 'puzzles', label: 'Puzzles', mark: '02' },
  { id: 'spar', label: 'Spar', mark: '03' },
  { id: 'library', label: 'Library', mark: '04' },
];

export default function BottomTabs({ active, onChange }: BottomTabsProps) {
  return (
    <nav className="bottom-tabs" aria-label="Main navigation">
      {tabs.map((tab) => (
        <button
          className={`tab-button${active === tab.id ? ' active' : ''}`}
          key={tab.id}
          onClick={() => onChange(tab.id)}
          aria-current={active === tab.id ? 'page' : undefined}
        >
          <span className="tab-mark">{tab.mark}</span>
          <span>{tab.label}</span>
        </button>
      ))}
    </nav>
  );
}