import React, { useState } from 'react';
import {
  Plus,
  MessageSquare,
  FolderOpen,
  PenTool,
  Table2,
  FileText,
  FileEdit,
  Landmark,
  Shield,
  Image as ImageIcon,
  Settings,
  Trash2,
  Bookmark,
  Search,
  X,
  Pencil,
  Check,
  Compass,
  MessageSquarePlus,
} from 'lucide-react';
import type { ChatSessionRecord } from '../services/workspaceStore';

export type WorkspaceSection =
  | 'chat'
  | 'daily_discoveries'
  | 'rbi_news'
  | 'writing'
  | 'excel'
  | 'reports'
  | 'pdf_tools'
  | 'image_creator'
  | 'saved_files'
  | 'suggestions'
  | 'settings';

interface SidebarProps {
  activeSection: WorkspaceSection;
  onSelectSection: (section: WorkspaceSection) => void;
  onOpenAdminPortal: () => void;
  onNewChat: () => void;
  chats: ChatSessionRecord[];
  activeChatId: string | null;
  onSelectChat: (chatId: string) => void;
  onRenameChat: (chatId: string, newTitle: string) => Promise<void> | void;
  onDeleteChat: (chatId: string) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const EMBLEM_SRC = '/src/assets/images/madhu_assistant_emblem_1797312776288.jpg';

export const Sidebar: React.FC<SidebarProps> = ({
  activeSection,
  onSelectSection,
  onOpenAdminPortal,
  onNewChat,
  chats,
  activeChatId,
  onSelectChat,
  onRenameChat,
  onDeleteChat,
  mobileOpen,
  onCloseMobile,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [imgFailed, setImgFailed] = useState(false);
  const [editingChatId, setEditingChatId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');

  const filteredChats = chats.filter((c) =>
    c.title.toLowerCase().includes(searchQuery.trim().toLowerCase())
  );

  const navItems: Array<{ id: WorkspaceSection; label: string; icon: React.ReactNode }> = [
    { id: 'daily_discoveries', label: 'Daily Discoveries', icon: <Compass className="w-4 h-4 shrink-0" /> },
    { id: 'rbi_news', label: 'RBI Latest News', icon: <Landmark className="w-4 h-4 shrink-0" /> },
    { id: 'saved_files', label: 'Saved Documents', icon: <FolderOpen className="w-4 h-4 shrink-0" /> },
    { id: 'writing', label: 'Writing', icon: <PenTool className="w-4 h-4 shrink-0" /> },
    { id: 'excel', label: 'Excel', icon: <Table2 className="w-4 h-4 shrink-0" /> },
    { id: 'image_creator', label: 'Image Creator', icon: <ImageIcon className="w-4 h-4 shrink-0" /> },
    { id: 'suggestions', label: 'Suggestions', icon: <MessageSquarePlus className="w-4 h-4 shrink-0" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4 shrink-0" /> },
  ];

  const commitRename = async (chatId: string) => {
    const trimmed = editingTitle.trim();
    setEditingChatId(null);
    if (!trimmed) return;
    await onRenameChat(chatId, trimmed);
  };

  const sidebarContent = (
    <aside className="w-[264px] h-full flex flex-col bg-neutral-100 dark:bg-[#08090C] border-r border-neutral-200 dark:border-white/10 select-none">
      <div className="px-4 py-4 flex items-center justify-between border-b border-neutral-200 dark:border-white/10">
        <button
          type="button"
          onClick={() => {
            onSelectSection('chat');
            onCloseMobile();
          }}
          className="flex items-center gap-2.5 text-left min-w-0"
        >
          {!imgFailed ? (
            <img
              src={EMBLEM_SRC}
              alt="Madhu emblem"
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="w-8 h-8 rounded-lg object-cover border border-red-500/40 shrink-0"
            />
          ) : (
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-red-600 to-emerald-600 flex items-center justify-center text-white font-bold text-sm shrink-0">
              M
            </div>
          )}
          <div className="min-w-0">
            <div className="text-sm font-bold tracking-tight text-neutral-900 dark:text-white truncate font-display">
              MADHU
            </div>
            <div className="text-[11px] text-neutral-500 dark:text-neutral-400 truncate">
              Super Intelligent Assistant
            </div>
          </div>
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close sidebar"
          className="lg:hidden p-1.5 rounded-lg text-neutral-500 hover:text-neutral-900 dark:hover:text-white"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-3">
        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg madhu-btn-primary text-sm font-semibold whitespace-nowrap shadow-md shadow-red-950/25"
        >
          <Plus className="w-4 h-4 shrink-0" />
          New Chat
        </button>
      </div>

      <nav className="px-3 pb-3 space-y-0.5 border-b border-neutral-200 dark:border-white/10">
        {navItems.map((item) => {
          const isActive = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectSection(item.id);
                onCloseMobile();
              }}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                isActive
                  ? 'bg-red-500/12 text-red-700 dark:text-red-300 border border-red-500/30'
                  : 'border border-transparent text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-white/[0.05]'
              }`}
            >
              <span className={isActive ? 'text-red-500 dark:text-red-400' : 'text-neutral-500 dark:text-neutral-400'}>
                {item.icon}
              </span>
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="flex-1 flex flex-col min-h-0 px-3 pt-3">
        <div className="flex items-center justify-between px-1 mb-2">
          <span className="text-xs font-semibold text-neutral-500 dark:text-neutral-400">
            Chat History
          </span>
          <span className="text-xs text-neutral-400 tabular-nums">{chats.length}</span>
        </div>

        <div className="relative mb-2">
          <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter chats..."
            className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg border border-neutral-200 dark:border-white/10 bg-white dark:bg-[#0D1014] text-neutral-800 dark:text-neutral-200 placeholder:text-neutral-400 focus:outline-none focus:ring-1 focus:ring-red-500/70"
          />
        </div>

        <div className="flex-1 overflow-y-auto space-y-1 pb-4">
          {filteredChats.length === 0 ? (
            <p className="px-2 py-4 text-xs text-neutral-500 dark:text-neutral-400">
              {chats.length === 0
                ? 'Your conversations will appear here once started.'
                : 'No matching chats.'}
            </p>
          ) : (
            filteredChats.map((chat) => {
              const selected = activeSection === 'chat' && activeChatId === chat.id;
              const isEditing = editingChatId === chat.id;
              return (
                <div
                  key={chat.id}
                  className={`group flex items-center gap-1 px-2.5 py-2 rounded-lg transition-colors ${
                    selected
                      ? 'bg-white dark:bg-white/[0.07] text-neutral-900 dark:text-white border border-red-500/35'
                      : 'border border-transparent text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200/60 dark:hover:bg-white/[0.04]'
                  }`}
                >
                  {isEditing ? (
                    <div className="flex-1 flex items-center gap-1 min-w-0">
                      <input
                        type="text"
                        value={editingTitle}
                        autoFocus
                        onChange={(e) => setEditingTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void commitRename(chat.id);
                          if (e.key === 'Escape') setEditingChatId(null);
                        }}
                        className="flex-1 min-w-0 px-1.5 py-0.5 text-xs rounded border border-red-500 bg-white dark:bg-[#0D1014] text-neutral-900 dark:text-white focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void commitRename(chat.id)}
                        aria-label="Save chat title"
                        className="p-1 rounded text-emerald-500 hover:bg-emerald-500/10"
                      >
                        <Check className="w-3 h-3" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          onSelectChat(chat.id);
                          onCloseMobile();
                        }}
                        className="flex-1 flex items-center gap-2 text-left min-w-0"
                      >
                        <MessageSquare className="w-3.5 h-3.5 shrink-0 text-neutral-400" />
                        <span className="text-xs font-medium truncate">{chat.title}</span>
                      </button>
                      {chat.isSaved && (
                        <Bookmark className="w-3 h-3 shrink-0 text-emerald-500" aria-label="Saved" />
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingChatId(chat.id);
                          setEditingTitle(chat.title);
                        }}
                        aria-label="Rename chat"
                        className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded text-neutral-400 hover:text-emerald-400 transition-opacity"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteChat(chat.id);
                        }}
                        aria-label="Delete chat"
                        className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded text-neutral-400 hover:text-red-500 transition-opacity"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      <div className="p-2.5 border-t border-neutral-200 dark:border-white/10 shrink-0">
        <button
          type="button"
          onClick={() => {
            onOpenAdminPortal();
            onCloseMobile();
          }}
          className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[11px] font-medium text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-200/60 dark:hover:bg-white/[0.05] transition-colors"
        >
          <span className="inline-flex items-center gap-2">
            <Shield className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
            <span>Admin Portal</span>
          </span>
          <span className="w-1.5 h-1.5 rounded-full bg-red-500/80" aria-hidden="true" />
        </button>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden lg:block h-full shrink-0">{sidebarContent}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="fixed inset-0 bg-black/70 backdrop-blur-xs" onClick={onCloseMobile} />
          <div className="relative z-10 h-full">{sidebarContent}</div>
        </div>
      )}
    </>
  );
};
