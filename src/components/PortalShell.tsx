import React, { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  BookOpen,
  FilePlus2,
  Send,
  FileSpreadsheet,
  Library,
  Scale,
  Inbox,
  LogOut,
  Menu,
  X,
  Users,
  UserCheck,
  ChevronDown,
  ChevronRight,
  GraduationCap,
  Database,
  Activity,
  KeyRound,
} from 'lucide-react';
import type { AuthUser } from '../types/exam';
import { InstitutionalCrest } from './InstitutionalCrest';

export type FacultyRoute =
  | 'dashboard'
  | 'question-bank'
  | 'import-activity'
  | 'paper-builder'
  | 'submissions';
export type AdminRoute =
  | 'dashboard'
  | 'curriculum'
  | 'subjects'
  | 'faculty-master'
  | 'faculty-accounts'
  | 'faculty-allocation'
  | 'data-import'
  | 'exam-pattern'
  | 'question-bank'
  | 'import-activity'
  | 'submissions';

export type PortalRoute = FacultyRoute | AdminRoute;

interface NavItem {
  id: PortalRoute;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  count?: number;
}

interface NavGroup {
  groupId: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  children: NavItem[];
}

type SidebarEntry = NavItem | NavGroup;

function isNavGroup(entry: SidebarEntry): entry is NavGroup {
  return 'children' in entry;
}

interface PortalShellProps {
  user: AuthUser;
  activeRoute: PortalRoute;
  onNavigate: (route: PortalRoute) => void;
  onLogout: () => void;
  pageTitle: string;
  pageSubtitle?: string;
  hidePageHeader?: boolean;
  headerAction?: React.ReactNode;
  topBanner?: React.ReactNode;
  submissionCount?: number;
  activeImportCount?: number;
  children: React.ReactNode;
}

export const PortalShell: React.FC<PortalShellProps> = ({
  user,
  activeRoute,
  onNavigate,
  onLogout,
  pageTitle,
  pageSubtitle,
  hidePageHeader = false,
  headerAction,
  topBanner,
  submissionCount,
  activeImportCount,
  children,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({
    'faculty-courses': true,
    'question-bank-group': true,
  });

  useEffect(() => {
    if (
      activeRoute === 'faculty-master' ||
      activeRoute === 'faculty-accounts' ||
      activeRoute === 'faculty-allocation' ||
      activeRoute === 'data-import'
    ) {
      setOpenGroups((prev) => ({ ...prev, 'faculty-courses': true }));
    }
    if (activeRoute === 'question-bank' || activeRoute === 'import-activity') {
      setOpenGroups((prev) => ({ ...prev, 'question-bank-group': true }));
    }
  }, [activeRoute]);

  const navEntries: SidebarEntry[] =
    user.role === 'faculty'
      ? [
          { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
          {
            groupId: 'question-bank-group',
            label: 'Question Bank',
            icon: BookOpen,
            children: [
              { id: 'question-bank', label: 'Subjects & Questions', icon: BookOpen },
              {
                id: 'import-activity',
                label: 'Import Activity',
                icon: Activity,
                count: activeImportCount,
              },
            ],
          },
          { id: 'paper-builder', label: 'Question Paper Builder', icon: FilePlus2 },
          {
            id: 'submissions',
            label: 'My Submissions',
            icon: Send,
            count: submissionCount,
          },
        ]
      : [
          { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
          { id: 'curriculum', label: 'Academic Curriculum', icon: FileSpreadsheet },
          { id: 'subjects', label: 'Subject Management', icon: Library },
          {
            groupId: 'faculty-courses',
            label: 'Faculty & Courses',
            icon: GraduationCap,
            children: [
              { id: 'faculty-master', label: 'Faculty Master', icon: Users },
              { id: 'faculty-accounts', label: 'Account Status', icon: KeyRound },
              { id: 'faculty-allocation', label: 'Faculty Allocation', icon: UserCheck },
              { id: 'data-import', label: 'Data Import', icon: Database },
            ],
          },
          { id: 'exam-pattern', label: 'Examination Management', icon: Scale },
          {
            groupId: 'question-bank-group',
            label: 'Question Bank',
            icon: BookOpen,
            children: [
              { id: 'question-bank', label: 'Department Question Bank', icon: BookOpen },
              {
                id: 'import-activity',
                label: 'Import Activity',
                icon: Activity,
                count: activeImportCount,
              },
            ],
          },
          {
            id: 'submissions',
            label: 'Question Paper Submissions',
            icon: Inbox,
            count: submissionCount,
          },
        ];

  const handleSelectRoute = (id: PortalRoute) => {
    onNavigate(id);
    setMobileMenuOpen(false);
  };

  const renderNavButton = (item: NavItem, nested = false) => {
    const Icon = item.icon;
    const active = activeRoute === item.id;
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => handleSelectRoute(item.id)}
        aria-current={active ? 'page' : undefined}
        className={`w-full flex items-center gap-2.5 ${
          nested ? 'pl-8 pr-3 py-2 text-[12.5px]' : 'px-3 py-2.5 text-[13px]'
        } rounded-2xl text-left transition-all cursor-pointer ${
          active
            ? 'bg-gradient-to-r from-[#5274F2] via-[#686AEF] to-[#8662EE] text-white font-semibold shadow-[0_8px_22px_-6px_rgba(82,116,242,0.52)]'
            : 'text-[#172554]/85 font-medium hover:bg-white/65 hover:text-[#172554]'
        }`}
      >
        <Icon
          className={`${nested ? 'w-3.5 h-3.5' : 'w-4 h-4'} shrink-0 ${
            active ? 'text-white' : 'text-[#172554]/75'
          }`}
        />
        <span className="flex-1 leading-snug">{item.label}</span>
        {typeof item.count === 'number' && item.count > 0 && (
          <span
            className={`text-[11px] font-mono-num shrink-0 ${
              active ? 'text-white/90' : 'text-[#64748B]'
            }`}
          >
            {item.count}
          </span>
        )}
      </button>
    );
  };

  const renderSidebarNav = () => (
    <div className="flex flex-col h-full">
      <div className="px-3 pt-3 pb-1 flex items-center justify-end lg:hidden">
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="Close navigation menu"
          className="p-1.5 rounded-lg text-[#64748B] hover:text-[#172554] hover:bg-white/60 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav
        className="flex-1 overflow-y-auto px-3 py-3 space-y-1"
        aria-label="Primary portal navigation"
      >
        {navEntries.map((entry) => {
          if (!isNavGroup(entry)) {
            return renderNavButton(entry);
          }
          const GroupIcon = entry.icon;
          const groupHasActive = entry.children.some((c) => c.id === activeRoute);
          const isOpen = openGroups[entry.groupId] ?? true;
          return (
            <div key={entry.groupId} className="space-y-1">
              <button
                type="button"
                onClick={() =>
                  setOpenGroups((prev) => ({
                    ...prev,
                    [entry.groupId]: !(prev[entry.groupId] ?? true),
                  }))
                }
                aria-expanded={isOpen}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-2xl text-left text-[13px] transition-all cursor-pointer ${
                  groupHasActive && !isOpen
                    ? 'bg-white/80 text-[#3975E8] font-semibold'
                    : 'text-[#172554]/85 font-semibold hover:bg-white/65 hover:text-[#172554]'
                }`}
              >
                <GroupIcon
                  className={`w-4 h-4 shrink-0 ${
                    groupHasActive ? 'text-[#3975E8]' : 'text-[#172554]/75'
                  }`}
                />
                <span className="flex-1 leading-snug">{entry.label}</span>
                {isOpen ? (
                  <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                )}
              </button>
              {isOpen && (
                <div className="space-y-1">
                  {entry.children.map((child) => renderNavButton(child, true))}
                </div>
              )}
            </div>
          );
        })}
      </nav>
    </div>
  );

  return (
    <div className="relative min-h-screen w-full flex flex-col">
      {/* Frozen ambient pastel cyan / lavender / warm peach / cool blue glass backdrop */}
      <div className="ambient-canvas no-print" aria-hidden="true">
        <div className="ambient-orb-cyan" />
        <div className="ambient-orb-lavender" />
        <div className="ambient-orb-peach" />
        <div className="ambient-orb-blue" />
      </div>

      <div className="relative z-10 w-full max-w-[1600px] mx-auto flex-1 flex flex-col p-3 sm:p-4 lg:p-5 gap-4">
        {/* Full-Width Translucent Glass Institutional Top Bar (matches approved screenshot) */}
        <header className="no-print glass-nav rounded-3xl px-4 sm:px-6 py-3 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 sm:gap-4 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden glass-btn rounded-xl p-2 text-[#172554] shrink-0"
            >
              <Menu className="w-4 h-4" />
            </button>

            {/* Official uploaded SRMIST & SRM College of Pharmacy logos preserving exact aspect ratios */}
            <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
              <InstitutionalCrest variant="srm" height={36} className="hidden sm:block" />
              <span
                aria-hidden="true"
                className="hidden sm:block h-7 w-px bg-[#172554]/12 shrink-0"
              />
              <InstitutionalCrest variant="college" height={40} />
            </div>

            <div className="min-w-0">
              <p className="font-display text-sm sm:text-base font-bold text-[#172554] truncate leading-tight">
                SRMCOP ExamSuite
              </p>
              <p className="text-[11px] sm:text-xs text-[#64748B] truncate mt-0.5">
                SRM College of Pharmacy, SRMIST ·{' '}
                {user.role === 'faculty' ? 'Faculty Portal' : 'Sessional Committee – Admin'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {headerAction}
            <div className="hidden md:block text-right leading-tight">
              <p className="text-xs font-semibold text-[#172554] whitespace-nowrap">
                {user.displayName}
              </p>
              <p className="text-[11px] font-mono-num text-[#64748B] whitespace-nowrap">
                {user.role === 'faculty'
                  ? `Faculty ID: ${user.facultyCode || user.username}`
                  : `@${user.username}`}
              </p>
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="glass-btn rounded-xl px-3 py-2 text-xs font-semibold text-[#172554] hover:text-red-600 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Logout</span>
            </button>
          </div>
        </header>

        {/* Body Layout: Floating Translucent Sidebar + Spacious Content Viewport */}
        <div className="flex-1 flex gap-4 lg:gap-5 items-start min-w-0">
          {/* Desktop Floating Glass Sidebar */}
          <aside className="no-print hidden lg:flex flex-col w-[274px] shrink-0 sticky top-5 max-h-[calc(100vh-40px)]">
            <div className="glass-nav rounded-3xl overflow-hidden flex flex-col">
              {renderSidebarNav()}
            </div>
          </aside>

          {/* Mobile / Tablet Slide-out Glass Drawer */}
          {mobileMenuOpen && (
            <div className="no-print fixed inset-0 z-50 lg:hidden flex">
              <div
                className="fixed inset-0 bg-[#172554]/20 backdrop-blur-sm"
                onClick={() => setMobileMenuOpen(false)}
                aria-hidden="true"
              />
              <aside className="relative w-[290px] max-w-[88vw] h-full p-3 z-10">
                <div className="glass-panel-strong rounded-3xl h-full overflow-hidden flex flex-col">
                  {renderSidebarNav()}
                </div>
              </aside>
            </div>
          )}

          {/* Main Workspace */}
          <main className="flex-1 min-w-0 space-y-4">
            {/* Persistent non-blocking background import progress & notifications */}
            {topBanner}

            {/* Clean editorial page heading matching approved screenshot */}
            {!hidePageHeader && (
              <div className="no-print px-1">
                <h1 className="font-display text-2xl sm:text-[28px] font-bold text-[#172554] tracking-tight leading-tight">
                  {pageTitle}
                </h1>
                {pageSubtitle && (
                  <p className="text-xs sm:text-sm text-[#64748B] mt-0.5">{pageSubtitle}</p>
                )}
              </div>
            )}

            {children}
          </main>
        </div>
      </div>
    </div>
  );
};
