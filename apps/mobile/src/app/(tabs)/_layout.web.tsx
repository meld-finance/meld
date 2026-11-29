import { router } from 'expo-router';
import { TabList, TabSlot, TabTrigger, Tabs, type TabListProps, type TabTriggerSlotProps } from 'expo-router/ui';
import { useState, type ReactNode } from 'react';
import { Linking, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';

import { ChatPanel } from '@/components/chat/chat-panel';
import { DemoModeModal } from '@/components/demo/demo-mode-modal';
import { Icon, type IconName } from '@/components/icon';
import { Logo } from '@/components/logo';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { UpdatePill } from '@/components/update-controls';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth';
import { ChatPanelProvider, useChatPanel } from '@/lib/chat-panel';
import { pendingVersion, useUpdateState } from '@/lib/desktop';
import { useAlerts, useProfile } from '@/lib/queries';
import { useSetupStatus, useSwitchDemoMode } from '@/lib/setup';
import { useThemePref, type ThemePref } from '@/lib/theme-pref';
import { useTour } from '@/lib/tour';

/** Below this window width the sidebar collapses to an icon rail. */
const COMPACT_BELOW = 1000;
/** Below this window width (phones) the nav moves to a bottom tab bar, leaving the page the full width. */
const PHONE_BELOW = 640;
const WEBSITE_URL = 'https://meld-finance.github.io/meld/';
const DOCS_URL = 'https://meld-finance.github.io/meld/docs/';

// Web: a left sidebar instead of a bottom tab bar. Keep the order in step with _layout.tsx.
export default function TabLayout() {
  return (
    <ChatPanelProvider>
      <TabNavigator />
    </ChatPanelProvider>
  );
}

type NavLayout = 'wide' | 'compact' | 'phone';

function TabNavigator() {
  const width = useWindowDimensions().width;
  const layout: NavLayout = width < PHONE_BELOW ? 'phone' : width < COMPACT_BELOW ? 'compact' : 'wide';
  const phone = layout === 'phone';
  const panel = useChatPanel();
  // Hidden rather than unmounted, so the page keeps its scroll and state under an expanded chat.
  const pageHidden = !!panel?.isOpen && panel.expanded;
  // TabTriggers must be the nav's direct children so Tabs can discover them.
  const items = [
    <TabTrigger key="index" name="index" href="/" asChild>
      <NavItem icon="home" layout={layout}>
        Home
      </NavItem>
    </TabTrigger>,
    <TabTrigger key="ask" name="ask" href="/ask" asChild>
      <NavItem icon="sparkles" layout={layout}>
        Ask Meld
      </NavItem>
    </TabTrigger>,
    <TabTrigger key="accounts" name="accounts" href="/accounts" asChild>
      <NavItem icon="wallet" layout={layout}>
        Accounts
      </NavItem>
    </TabTrigger>,
    <TabTrigger key="spending" name="spending" href="/spending" asChild>
      <NavItem icon="barChart" layout={layout}>
        Cash Flow
      </NavItem>
    </TabTrigger>,
    <TabTrigger key="plan" name="plan" href="/plan" asChild>
      <NavItem icon="flag" layout={layout}>
        Plan
      </NavItem>
    </TabTrigger>,
  ];
  return (
    <Tabs style={[styles.root, phone && styles.rootPhone]}>
      {!phone && (
        <TabList asChild>
          <Sidebar compact={layout === 'compact'}>{items}</Sidebar>
        </TabList>
      )}
      <View style={styles.content}>
        <ThemedView style={[styles.main, pageHidden && styles.hidden]}>
          <TopBar phone={phone} />
          <TabSlot style={styles.main} />
        </ThemedView>
        <ChatPanel />
      </View>
      {phone && (
        <TabList asChild>
          <BottomBar>{items}</BottomBar>
        </TabList>
      )}
    </Tabs>
  );
}

function BottomBar({ children, style: _style, ...props }: TabListProps) {
  const theme = useTheme();
  return (
    <View {...props} style={[styles.bottomBar, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
      {children}
    </View>
  );
}

function Sidebar({ compact, children, style: _style, ...props }: TabListProps & { compact: boolean }) {
  const theme = useTheme();
  return (
    <View
      {...props}
      style={[styles.sidebar, compact && styles.sidebarCompact, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
      <View style={[styles.brand, compact && styles.brandCompact]}>
        <Logo />
        {!compact && <ThemedText style={styles.brandText}>Meld</ThemedText>}
      </View>
      <View style={styles.nav}>{children}</View>
      <View style={[styles.footer, compact && styles.footerCompact]}>
        {!compact && (
          <>
            <ThemedText type="small" themeColor="textSecondary" style={styles.tagline}>
              All your money.{'\n'}All your goals. One place.
            </ThemedText>
            <View style={styles.footerLinks}>
              <ThemedText type="small" themeColor="tint" accessibilityRole="link" onPress={() => void Linking.openURL(WEBSITE_URL)}>
                Website
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                ·
              </ThemedText>
              <ThemedText type="small" themeColor="tint" accessibilityRole="link" onPress={() => void Linking.openURL(DOCS_URL)}>
                Docs
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                ·
              </ThemedText>
              <ThemedText type="small" themeColor="tint" accessibilityRole="link" onPress={() => router.push('/feedback')}>
                Feedback
              </ThemedText>
            </View>
          </>
        )}
        <ThemeToggle compact={compact} />
      </View>
    </View>
  );
}

const THEME_OPTIONS: { value: ThemePref; icon: IconName; label: string }[] = [
  { value: 'system', icon: 'monitor', label: 'Match system' },
  { value: 'light', icon: 'sun', label: 'Light' },
  { value: 'dark', icon: 'moon', label: 'Dark' },
];

/** Light, dark, or the device's scheme. Compact, one button steps through them. */
function ThemeToggle({ compact }: { compact: boolean }) {
  const theme = useTheme();
  const [pref, setPref] = useThemePref();
  if (compact) {
    const i = THEME_OPTIONS.findIndex((o) => o.value === pref);
    const current = THEME_OPTIONS[i]!;
    const next = THEME_OPTIONS[(i + 1) % THEME_OPTIONS.length]!;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Theme: ${current.label}. Switch to ${next.label}`}
        onPress={() => setPref(next.value)}
        style={({ hovered, pressed }) => [
          styles.themeOption,
          hovered && { backgroundColor: theme.backgroundSelected },
          pressed && styles.pressed,
        ]}>
        <Icon name={current.icon} size={18} themeColor="textSecondary" />
      </Pressable>
    );
  }
  return (
    <View accessibilityRole="radiogroup" style={[styles.themeToggle, { borderColor: theme.border }]}>
      {THEME_OPTIONS.map((o) => {
        const selected = o.value === pref;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityLabel={o.label}
            accessibilityState={{ selected }}
            onPress={() => setPref(o.value)}
            style={({ hovered, pressed }) => [
              styles.themeOption,
              styles.themeOptionWide,
              selected ? { backgroundColor: theme.backgroundSelected } : hovered && { backgroundColor: theme.background },
              pressed && styles.pressed,
            ]}>
            <Icon name={o.icon} size={16} themeColor={selected ? 'tint' : 'textSecondary'} />
          </Pressable>
        );
      })}
    </View>
  );
}

type NavItemProps = Omit<TabTriggerSlotProps, 'children'> & { icon: IconName; layout: NavLayout; children: string };

// `ref` is dropped: the slot's ref type doesn't match Pressable's, and nav items don't need one.
function NavItem({ icon, layout, children, isFocused, ref: _ref, ...props }: NavItemProps) {
  const theme = useTheme();
  const [hovered, setHovered] = useState(false);
  const compact = layout === 'compact';
  if (layout === 'phone') {
    return (
      <Pressable {...props} accessibilityLabel={children} style={({ pressed }) => [styles.tabItem, pressed && styles.pressed]}>
        <Icon name={icon} size={22} themeColor={isFocused ? 'tint' : 'textSecondary'} />
        <ThemedText
          numberOfLines={1}
          themeColor={isFocused ? 'text' : 'textSecondary'}
          style={[styles.tabLabel, isFocused && styles.navTextActive]}>
          {children}
        </ThemedText>
      </Pressable>
    );
  }
  return (
    <Pressable
      {...props}
      accessibilityLabel={children}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={({ pressed }) => [
        styles.navItem,
        compact && styles.navItemCompact,
        (isFocused || hovered) && { backgroundColor: theme.backgroundSelected },
        pressed && styles.pressed,
      ]}>
      <Icon name={icon} size={20} themeColor={isFocused ? 'tint' : 'text'} />
      {!compact && (
        <ThemedText themeColor={isFocused ? 'text' : 'textSecondary'} style={isFocused && styles.navTextActive}>
          {children}
        </ThemedText>
      )}
    </Pressable>
  );
}

function TopBar({ phone }: { phone: boolean }) {
  const theme = useTheme();
  const accent = useAccents().blue;
  const panel = useChatPanel();
  const { logout, canLock } = useAuth();
  const profile = useProfile();
  const unread = useAlerts().data?.unread ?? 0;
  const updateVersion = pendingVersion(useUpdateState());
  const status = useSetupStatus().data;
  const demo = status?.demo ?? false;
  const demoAvailable = status?.demoAvailable ?? false;
  const plaidReady = status?.plaidReady ?? false;
  const tour = useTour();
  const switchDemo = useSwitchDemoMode();
  const [open, setOpen] = useState(false);
  const [demoModalOpen, setDemoModalOpen] = useState(false);
  const name = profile.data?.displayName?.trim();
  const firstName = name?.split(/\s+/)[0];
  const initials = name
    ?.split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');

  return (
    <View style={[styles.topBar, phone && styles.topBarPhone]}>
      {phone && (
        <View style={styles.topBrand}>
          <Logo />
        </View>
      )}
      <UpdatePill compact={phone} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Ask Meld about this page"
        onPress={() => (panel?.isOpen ? panel.close() : panel?.openHome())}
        style={({ hovered, pressed }) => [
          styles.askButton,
          { borderColor: hovered ? accent.fg : theme.border, backgroundColor: theme.backgroundElement },
          pressed && styles.pressed,
        ]}>
        <Icon name="sparkles" size={18} color={accent.fg} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={unread ? `Alerts, ${unread} unread` : 'Alerts'}
        onPress={() => router.push('/alerts')}
        style={({ hovered, pressed }) => [
          styles.askButton,
          { borderColor: hovered ? theme.tint : theme.border, backgroundColor: theme.backgroundElement },
          pressed && styles.pressed,
        ]}>
        <Icon name="bell" size={18} themeColor={unread ? 'text' : 'textSecondary'} />
        {unread > 0 && (
          <View style={[styles.unread, { backgroundColor: theme.negative, borderColor: theme.background }]}>
            <ThemedText style={styles.unreadText}>{unread > 9 ? '9+' : unread}</ThemedText>
          </View>
        )}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Account menu"
        onPress={() => setOpen((o) => !o)}
        style={({ pressed }) => [styles.userButton, pressed && styles.pressed]}>
        <View style={[styles.avatar, { backgroundColor: theme.text }]}>
          {initials ? (
            <ThemedText type="smallBold" style={{ color: theme.backgroundElement }}>
              {initials}
            </ThemedText>
          ) : (
            <Icon name="user" size={16} color={theme.backgroundElement} />
          )}
        </View>
        {!phone && <ThemedText type="small">{firstName ?? 'Account'}</ThemedText>}
        <Icon name="chevronDown" size={16} themeColor="textSecondary" />
      </Pressable>
      {open && (
        <>
          {/* Click-away layer behind the menu. */}
          <Pressable style={styles.backdrop} onPress={() => setOpen(false)} accessibilityLabel="Close menu" />
          <ThemedView type="backgroundElement" style={[styles.menu, phone && styles.menuPhone, { borderColor: theme.border }]}>
            <MenuItem
              icon="user"
              onPress={() => {
                setOpen(false);
                router.push({ pathname: '/plan', params: { tab: 'profile' } });
              }}>
              Profile
            </MenuItem>
            <MenuItem
              icon="settings"
              onPress={() => {
                setOpen(false);
                router.push('/settings');
              }}>
              Settings
            </MenuItem>
            {!demo && demoAvailable && (
              <MenuItem
                icon="play"
                onPress={() => {
                  setOpen(false);
                  setDemoModalOpen(true);
                }}>
                Demo mode…
              </MenuItem>
            )}
            {demo && !tour.active && (
              <MenuItem
                icon="flag"
                onPress={() => {
                  setOpen(false);
                  tour.start();
                }}>
                Start demo tour
              </MenuItem>
            )}
            {demo && plaidReady && (
              <MenuItem
                icon="arrowRight"
                onPress={() => {
                  setOpen(false);
                  switchDemo.mutate({ enabled: false });
                }}>
                Back to my accounts
              </MenuItem>
            )}
            <MenuItem
              icon="tag"
              dot={!!updateVersion}
              onPress={() => {
                setOpen(false);
                router.push('/releases');
              }}>
              What’s new
            </MenuItem>
            <MenuItem
              icon="message"
              onPress={() => {
                setOpen(false);
                router.push('/feedback');
              }}>
              Send feedback
            </MenuItem>
            <MenuItem
              icon="arrowUpRight"
              onPress={() => {
                setOpen(false);
                void Linking.openURL(WEBSITE_URL);
              }}>
              Website
            </MenuItem>
            {/* Phones have no sidebar, so the theme toggle lives here. */}
            {phone && (
              <View style={styles.menuTheme}>
                <ThemeToggle compact={false} />
              </View>
            )}
            {canLock && (
              <MenuItem icon="lock" onPress={logout}>
                Lock
              </MenuItem>
            )}
          </ThemedView>
        </>
      )}
      <DemoModeModal visible={demoModalOpen} onClose={() => setDemoModalOpen(false)} />
    </View>
  );
}

/** `dot` marks something new behind the item (an update, on What's new). */
function MenuItem({ icon, onPress, dot, children }: { icon: IconName; onPress: () => void; dot?: boolean; children: ReactNode }) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      style={({ hovered, pressed }) => [
        styles.menuItem,
        hovered && { backgroundColor: theme.backgroundSelected },
        pressed && styles.pressed,
      ]}>
      <Icon name={icon} size={16} themeColor="textSecondary" />
      <ThemedText type="small">{children}</ThemedText>
      {dot && <View accessibilityLabel="Update available" style={[styles.menuDot, { backgroundColor: theme.tint }]} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: 'row' },
  rootPhone: { flexDirection: 'column' },
  content: { flex: 1, flexDirection: 'row' },
  main: { flex: 1 },
  bottomBar: { flexDirection: 'row', borderTopWidth: 1, paddingVertical: Spacing.one },
  tabItem: { flex: 1, alignItems: 'center', gap: 2, paddingVertical: Spacing.one, minWidth: 0 },
  tabLabel: { fontSize: 11, lineHeight: 14 },
  hidden: { display: 'none' },
  sidebar: {
    width: 248,
    borderRightWidth: 1,
    paddingVertical: Spacing.four,
    paddingHorizontal: Spacing.three,
    gap: Spacing.one,
  },
  sidebarCompact: { width: 72, paddingHorizontal: Spacing.two, alignItems: 'center' },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.two,
    marginBottom: Spacing.four,
  },
  brandCompact: { paddingHorizontal: 0 },
  brandText: { fontSize: 26, lineHeight: 32, fontWeight: 700, letterSpacing: -0.5 },
  nav: { gap: Spacing.one },
  navItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two + Spacing.half,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.two + Spacing.one,
  },
  navItemCompact: { paddingHorizontal: Spacing.three, gap: 0 },
  navTextActive: { fontWeight: 600 },
  footer: { marginTop: 'auto', gap: Spacing.three },
  footerCompact: { alignItems: 'center' },
  tagline: { paddingHorizontal: Spacing.two },
  footerLinks: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two, paddingHorizontal: Spacing.two },
  themeToggle: { flexDirection: 'row', borderWidth: 1, borderRadius: Spacing.five, padding: Spacing.half, gap: Spacing.half },
  themeOption: { padding: Spacing.two, borderRadius: Spacing.five, alignItems: 'center' },
  themeOptionWide: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
    zIndex: 10,
  },
  topBarPhone: { paddingHorizontal: Spacing.three },
  topBrand: { marginRight: 'auto' },
  askButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unread: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    paddingHorizontal: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unreadText: { color: '#ffffff', fontSize: 10, lineHeight: 12, fontWeight: 700 },
  userButton: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, padding: Spacing.one },
  avatar: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  backdrop: { position: 'absolute', top: -1000, right: -1000, bottom: -10000, left: -10000 },
  menu: {
    position: 'absolute',
    top: Spacing.three + 44,
    right: Spacing.four,
    minWidth: 180,
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.one,
    shadowColor: '#0F1B3D',
    shadowOpacity: 0.08,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 4 },
  },
  menuPhone: { right: Spacing.three },
  menuTheme: { padding: Spacing.one },
  menuDot: { width: 8, height: 8, borderRadius: 4, marginLeft: 'auto' },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.two,
  },
  pressed: { opacity: 0.7 },
});
