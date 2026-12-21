export type AppTab = 'today' | 'puzzles' | 'spar' | 'library';

interface BottomTabsProps {
  active: AppTab;
  onChange: (tab: AppTab) => void;
}

const tabs: { id: AppTab; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'puzzles', label: 'Puzzles' },
  { id: 'spar', label: 'Spar' },
  { id: 'library', label: 'Library' },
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
          <span>{tab.label}</span>
        </button>
      ))}
    </nav>
  );
}
