import ItemsListing from "@/components/ItemsListing.vue";
import type { MusicAssistantApi } from "@/plugins/api";
import { QueueOption, type Track } from "@/plugins/api/interfaces";
import { eventbus } from "@/plugins/eventbus";
import { store } from "@/plugins/store";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { genre } from "../fixtures/genre";
import { track } from "../fixtures/track";

// Tracks live subscriptions the way the api does, so one that outlives the
// listing stays listed here.
const events = vi.hoisted(() => {
  const listeners: unknown[] = [];
  return {
    listeners,
    subscribeMulti: (_types: unknown, handler: unknown) => {
      listeners.push(handler);
      return () => {
        const index = listeners.indexOf(handler);
        if (index !== -1) listeners.splice(index, 1);
      };
    },
  };
});

const mockGetLibraryGenres = vi.hoisted(() =>
  vi.fn<MusicAssistantApi["getLibraryGenres"]>(),
);
const mockSubscribeMulti = vi.hoisted(() => vi.fn());
const mockPlayMedia = vi.hoisted(() => vi.fn());
const mockHandlePlayBtnClick = vi.hoisted(() => vi.fn());
const mockToastError = vi.hoisted(() => vi.fn());

vi.mock("@/plugins/api", () => {
  const api = {
    providers: {},
    providerManifests: {},
    getLibraryGenres: mockGetLibraryGenres,
    playMedia: mockPlayMedia,
    subscribe_multi: mockSubscribeMulti,
  };
  return { api, default: api };
});

vi.mock("@/plugins/store", async () => {
  const { reactive } = await import("vue");
  return {
    store: reactive({
      dialogActive: false,
      showPlayersMenu: false,
      mobileLayout: false,
      activePlayer: undefined,
      activePlayerQueue: undefined,
      curQueueItem: undefined,
      currentUser: undefined,
      prevState: undefined,
    }),
  };
});

vi.mock("@/composables/userPreferences", async () => {
  const { computed } = await import("vue");
  return {
    useUserPreferences: () => ({
      getItemsListingPreferences: () => computed(() => ({})),
      setItemsListingPreference: vi.fn(),
    }),
  };
});

// helpers/utils transitively imports router/auth, which need a real browser
// environment; the listing only needs these two from it
vi.mock("@/helpers/utils", () => ({
  panelViewItemResponsive: () => 2,
  scrollElement: vi.fn(),
}));

vi.mock("@/helpers/media_item_actions", () => ({
  handleMenuBtnClick: vi.fn(),
  handlePlayBtnClick: mockHandlePlayBtnClick,
}));

vi.mock("vue-i18n", () => ({
  useI18n: () => ({ t: (key: string) => key, te: () => false }),
}));

// the search field reaches for the app-wide translator, which would otherwise
// build a real i18n instance off the mocked vue-i18n
vi.mock("@/plugins/i18n", () => ({ $t: (key: string) => key }));

vi.mock("vue-router", () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("vue-sonner", () => ({
  toast: { error: mockToastError, success: vi.fn() },
}));

const stubComponent = vi.hoisted(() => (name: string) => ({
  default: { name, template: "<div />" },
}));

vi.mock("@/components/Toolbar.vue", () => ({
  default: {
    name: "Toolbar",
    props: ["menuItems"],
    // the append slot is where the desktop search field goes, beside the
    // button that opens it
    template:
      '<div class="toolbar-stub"><slot name="title" /><slot name="append" /></div>',
  },
}));
vi.mock("@/components/Container.vue", () => stubComponent("Container"));
vi.mock("@/components/icons/GenreIcon.vue", () => stubComponent("GenreIcon"));
vi.mock("@/components/skeletons/ListViewSkeleton.vue", () =>
  stubComponent("ListViewSkeleton"),
);
vi.mock("@/components/skeletons/PanelViewSkeleton.vue", () =>
  stubComponent("PanelViewSkeleton"),
);
vi.mock("@/components/ListviewItem.vue", () => ({
  default: {
    name: "ListviewItem",
    props: ["item", "playAction", "disablePlayButton"],
    template: "<div />",
  },
}));
vi.mock("@/components/PanelviewItem.vue", () => stubComponent("PanelviewItem"));
vi.mock("@/components/PanelviewItemCompact.vue", () =>
  stubComponent("PanelviewItemCompact"),
);

/**
 * Number of handlers the real eventbus currently holds for the listing's
 * selection event, so a handler registered after teardown is visible.
 */
function clearSelectionHandlers() {
  return eventbus.all.get("clearSelection")?.length ?? 0;
}

function mountListingRaw(
  props: Partial<InstanceType<typeof ItemsListing>["$props"]> = {},
) {
  return mount(ItemsListing, {
    props: {
      itemtype: "tracks",
      path: "librarytracks",
      showGenreFilter: true,
      loadPagedData: vi.fn().mockResolvedValue([]),
      ...props,
    },
    global: {
      mocks: {
        $t: (key: string) => key,
        $vuetify: { display: { width: 1280 } },
      },
      stubs: {
        // the search field's clear control is a Button, so it has to be real
        Empty: true,
        EmptyContent: true,
        EmptyDescription: true,
        EmptyHeader: true,
        EmptyTitle: true,
        Tabs: true,
        TabsList: true,
        TabsTrigger: true,
        "v-divider": true,
      },
    },
  });
}

enableAutoUnmount(afterEach);

describe("ItemsListing unmount cleanup", () => {
  beforeEach(() => {
    eventbus.all.clear();
    events.listeners.length = 0;
    mockGetLibraryGenres.mockReset();
    mockGetLibraryGenres.mockResolvedValue([]);
    mockSubscribeMulti.mockReset();
    mockSubscribeMulti.mockImplementation(events.subscribeMulti);
    store.prevState = undefined;
  });

  it("undoes everything it set up when the listing is closed", async () => {
    const listing = mountListingRaw();
    await flushPromises();

    expect(clearSelectionHandlers()).toBe(1);
    expect(events.listeners).toHaveLength(1);

    listing.unmount();

    expect(clearSelectionHandlers()).toBe(0);
    expect(events.listeners).toHaveLength(0);
  });

  it("sets nothing up when the listing is closed while the genres are still loading", async () => {
    let resolveGenres: () => void = () => {};
    mockGetLibraryGenres.mockReturnValue(
      new Promise((resolve) => {
        resolveGenres = () => resolve([]);
      }),
    );
    const listing = mountListingRaw();
    // pin that the startup really is paused on the genres, so the assertions
    // below are about the resumed half and not about a startup that never ran
    expect(mockGetLibraryGenres).toHaveBeenCalled();

    listing.unmount();
    resolveGenres();
    await flushPromises();

    expect(clearSelectionHandlers()).toBe(0);
    expect(events.listeners).toHaveLength(0);
  });

  it("stops paging through the genres when the listing is closed mid-load", async () => {
    // a full page is what makes the loop ask for another one; taking the size
    // from the request keeps that true whatever page size the listing asks for
    let requestedPageSize = 0;
    let resolveFirstPage: () => void = () => {};
    mockGetLibraryGenres.mockImplementationOnce(({ limit } = {}) => {
      requestedPageSize = limit ?? 0;
      return new Promise((resolve) => {
        resolveFirstPage = () =>
          resolve(
            Array.from({ length: requestedPageSize }, (_, index) =>
              genre({ item_id: String(index), name: `Genre ${index}` }),
            ),
          );
      });
    });

    const listing = mountListingRaw();
    expect(mockGetLibraryGenres).toHaveBeenCalledTimes(1);
    // a page the listing never asked to fill would end the paging on its own,
    // leaving the assertion below true no matter what
    expect(requestedPageSize).toBeGreaterThan(0);

    listing.unmount();
    resolveFirstPage();
    await flushPromises();

    expect(mockGetLibraryGenres).toHaveBeenCalledTimes(1);
  });

  it("stops paging through the library when the listing is closed mid-selection", async () => {
    // a full page is what keeps the paging loop going; taking the size from the
    // request keeps that true whatever page size the listing asks for
    const fullPage = (limit: number) =>
      Array.from({ length: limit }, (_, index) =>
        track({ item_id: String(index), name: `Track ${index}` }),
      );
    let requestedPageSize = 0;
    let resolveHeldPage: () => void = () => {};
    const loadPagedData =
      vi.fn<(params: { limit: number }) => Promise<Track[]>>();
    loadPagedData
      // the load on mount, leaving more pages for the selection to page through
      .mockImplementationOnce(async ({ limit }) => fullPage(limit))
      // the first page the selection asks for, held open across the unmount
      .mockImplementationOnce(({ limit }) => {
        requestedPageSize = limit;
        return new Promise<Track[]>((resolve) => {
          resolveHeldPage = () => resolve(fullPage(limit));
        });
      })
      // a short page, so paging that carries on regardless still comes to an end
      .mockResolvedValue([]);

    const listing = mountListingRaw({ allowKeyHooks: true, loadPagedData });
    await flushPromises();
    expect(loadPagedData).toHaveBeenCalledTimes(1);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", ctrlKey: true }),
    );
    await flushPromises();
    // pin that selecting everything really is paused on a page request, so the
    // closing assertion is about the resumed loop and not one that never started
    expect(loadPagedData).toHaveBeenCalledTimes(2);
    // a page the listing never asked to fill would end the paging on its own,
    // leaving the closing assertion true no matter what
    expect(requestedPageSize).toBeGreaterThan(0);

    listing.unmount();
    resolveHeldPage();
    await flushPromises();

    expect(loadPagedData).toHaveBeenCalledTimes(2);
  });

  it("leaves a second listing on the page still clearing its own selection", async () => {
    const first = mountListingRaw();
    const second = mountListingRaw();
    await flushPromises();
    expect(clearSelectionHandlers()).toBe(2);

    // put the listing that stays into selection mode, so its reaction to the
    // event below is something to see
    const survivor = second.vm as unknown as { showCheckboxes: boolean };
    survivor.showCheckboxes = true;
    // a write that never landed would leave the closing assertion true anyway
    expect(survivor.showCheckboxes).toBe(true);

    first.unmount();
    eventbus.emit("clearSelection");

    expect(clearSelectionHandlers()).toBe(1);
    expect(survivor.showCheckboxes).toBe(false);
  });
});

describe("ItemsListing per-page search", () => {
  beforeEach(() => {
    eventbus.all.clear();
    events.listeners.length = 0;
    mockGetLibraryGenres.mockReset();
    mockGetLibraryGenres.mockResolvedValue([]);
    mockSubscribeMulti.mockReset();
    mockSubscribeMulti.mockImplementation(events.subscribeMulti);
    store.prevState = undefined;
    store.mobileLayout = false;
  });

  // the one button, which is a magnifier until the field is open and a close
  // cross after that
  const SEARCH_BUTTON_LABELS = [
    "tooltip.search",
    "tooltip.search_filter_active",
    "close",
  ];

  /** Clicks the magnifier in the toolbar, which is what opens the field. */
  async function toggleSearch(listing: ReturnType<typeof mountListingRaw>) {
    const items = listing
      .findComponent({ name: "Toolbar" })
      .props("menuItems") as { label?: string; action?: () => void }[];
    const search = items.find(
      (item) => item.label && SEARCH_BUTTON_LABELS.includes(item.label),
    );
    expect(search, "the toolbar offers a search toggle").toBeDefined();
    search!.action?.();
    await flushPromises();
  }

  function searchField(listing: ReturnType<typeof mountListingRaw>) {
    return listing.find(".search-field");
  }

  function searchButton(listing: ReturnType<typeof mountListingRaw>) {
    const items = listing
      .findComponent({ name: "Toolbar" })
      .props("menuItems") as { label?: string }[];
    return items.find(
      (item) => item.label && SEARCH_BUTTON_LABELS.includes(item.label),
    );
  }

  it("opens the field from the toolbar and closes it again", async () => {
    const listing = mountListingRaw({ showSearchButton: true });
    await flushPromises();
    expect(searchField(listing).exists()).toBe(false);

    await toggleSearch(listing);
    expect(searchField(listing).exists()).toBe(true);

    await toggleSearch(listing);
    expect(searchField(listing).exists()).toBe(false);
  });

  // the field opens into the slot the magnifier holds, so that button has to
  // become the way back out rather than staying a toggle nothing points at
  it("turns the toolbar magnifier into the close control while open", async () => {
    const listing = mountListingRaw({ showSearchButton: true });
    await flushPromises();

    expect(searchButton(listing)?.label).toBe("tooltip.search");

    await toggleSearch(listing);
    expect(searchButton(listing)?.label).toBe("close");

    await toggleSearch(listing);
    expect(searchButton(listing)?.label).toBe("tooltip.search");

    listing.unmount();
  });

  // on mobile the field is a row of its own with its own close button, so the
  // toolbar one stays a plain toggle
  it("leaves the mobile toolbar button a magnifier", async () => {
    store.mobileLayout = true;
    const mobile = mountListingRaw({ showSearchButton: true });
    await flushPromises();
    await toggleSearch(mobile);

    expect(searchButton(mobile)?.label).toBe("tooltip.search");
    expect(mobile.find(".listing-search--row").exists()).toBe(true);

    mobile.unmount();
  });

  it("only offers the clear button once there is a term", async () => {
    const listing = mountListingRaw({ showSearchButton: true });
    await flushPromises();
    await toggleSearch(listing);

    expect(listing.find('.search-field button[type="button"]').exists()).toBe(
      false,
    );

    await listing.get(".search-field input").setValue("hello");
    expect(listing.find('.search-field button[type="button"]').exists()).toBe(
      true,
    );

    listing.unmount();
  });

  it("names the listing it searches in its placeholder", async () => {
    const listing = mountListingRaw({
      itemtype: "artists",
      showSearchButton: true,
    });
    await flushPromises();
    await toggleSearch(listing);

    expect(listing.get(".search-field input").attributes("placeholder")).toBe(
      "search_in",
    );
  });

  // a desktop toolbar has room for the field, a phone toolbar does not
  it("puts the field in the toolbar on desktop and on its own row on mobile", async () => {
    const listing = mountListingRaw({
      showSearchButton: true,
      title: "Tracks",
    });
    await flushPromises();
    await toggleSearch(listing);

    expect(listing.find(".toolbar-stub .search-field").exists()).toBe(true);
    expect(listing.find(".listing-search--row").exists()).toBe(false);
    // and it sits beside the title rather than in place of it
    expect(listing.find(".toolbar-stub").text()).toContain("Tracks");

    listing.unmount();
    store.mobileLayout = true;
    const mobile = mountListingRaw({ showSearchButton: true });
    await flushPromises();
    await toggleSearch(mobile);

    expect(mobile.find(".toolbar-stub .search-field").exists()).toBe(false);
    expect(mobile.find(".listing-search--row").exists()).toBe(true);
  });

  // the X used to close the field along with the term, which took the search
  // away from under someone who only wanted to retype
  it("clears the term from the X without closing the field", async () => {
    const listing = mountListingRaw({ showSearchButton: true });
    await flushPromises();
    await toggleSearch(listing);
    await listing.get(".search-field input").setValue("hello");

    await listing.get('.search-field button[type="button"]').trigger("click");
    await flushPromises();

    expect(searchField(listing).exists()).toBe(true);
    expect(
      (listing.get(".search-field input").element as HTMLInputElement).value,
    ).toBe("");
  });

  it("drops the term when the field is closed", async () => {
    const listing = mountListingRaw({ showSearchButton: true });
    await flushPromises();
    await toggleSearch(listing);

    await listing.get(".search-field input").setValue("hello");
    await toggleSearch(listing);
    await toggleSearch(listing);

    expect(
      (listing.get(".search-field input").element as HTMLInputElement).value,
    ).toBe("");
  });
});

describe("ItemsListing contextual track playback", () => {
  beforeEach(() => {
    eventbus.all.clear();
    events.listeners.length = 0;
    mockGetLibraryGenres.mockReset();
    mockGetLibraryGenres.mockResolvedValue([]);
    mockSubscribeMulti.mockReset();
    mockSubscribeMulti.mockImplementation(events.subscribeMulti);
    mockPlayMedia.mockReset();
    mockPlayMedia.mockResolvedValue(undefined);
    mockHandlePlayBtnClick.mockReset();
    mockToastError.mockReset();
    store.prevState = undefined;
    store.mobileLayout = false;
    store.activePlayer = { available: true } as typeof store.activePlayer;
    store.activePlayerQueue = {
      queue_id: "queue-a",
      shuffle_enabled: true,
    } as typeof store.activePlayerQueue;
  });

  it("loads every filtered page and starts at the clicked track", async () => {
    const tracks = Array.from({ length: 502 }, (_, index) =>
      track({ item_id: String(index), name: `Track ${index}` }),
    );
    const clicked = tracks[317];
    const loadPagedData = vi.fn(
      async (params: { limit: number; offset: number }) => {
        if (params.limit === 50) return [clicked];
        return tracks.slice(params.offset, params.offset + params.limit);
      },
    );
    const listing = mountListingRaw({
      loadPagedData,
      playListingOnTrackClick: true,
    });
    await flushPromises();
    const vm = listing.vm as unknown as {
      params: {
        search: string;
        sortBy: string;
        provider?: string[];
        genreIds?: number[];
      };
    };
    vm.params.search = "needle";
    vm.params.sortBy = "duration_desc";
    vm.params.provider = ["provider-a"];
    vm.params.genreIds = [4, 7];

    const vmWithPlay = listing.vm as unknown as {
      playListingFromItem: (item: Track, x: number, y: number) => Promise<void>;
    };
    await vmWithPlay.playListingFromItem(clicked, 10, 20);

    expect(loadPagedData).toHaveBeenCalledWith(
      expect.objectContaining({
        search: "needle",
        sortBy: "duration_desc",
        provider: ["provider-a"],
        genreIds: [4, 7],
        limit: 500,
        offset: 0,
      }),
    );
    expect(loadPagedData).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 500, offset: 500 }),
    );
    expect(mockPlayMedia).toHaveBeenCalledWith(
      tracks.map((item) => item.uri),
      QueueOption.REPLACE,
      { start_index: 317, queue_id: "queue-a", shuffle: true },
    );
  });

  it("falls back to ordinary single-item playback when no player is available", async () => {
    const clicked = track({ item_id: "clicked" });
    const loadPagedData = vi.fn().mockResolvedValue([clicked]);
    const listing = mountListingRaw({
      loadPagedData,
      playListingOnTrackClick: true,
    });
    await flushPromises();
    store.activePlayer = undefined;

    const vmWithPlay = listing.vm as unknown as {
      playListingFromItem: (item: Track, x: number, y: number) => Promise<void>;
    };
    await vmWithPlay.playListingFromItem(clicked, 12, 34);

    expect(mockHandlePlayBtnClick).toHaveBeenCalledWith(
      clicked,
      12,
      34,
      undefined,
      undefined,
      "name",
    );
    expect(loadPagedData).toHaveBeenCalledTimes(1);
    expect(mockPlayMedia).not.toHaveBeenCalled();
  });

  it("reports a page-load failure without replacing the queue", async () => {
    const clicked = track({ item_id: "clicked" });
    const loadPagedData = vi
      .fn()
      .mockResolvedValueOnce([clicked])
      .mockRejectedValueOnce(new Error("offline"));
    const listing = mountListingRaw({
      loadPagedData,
      playListingOnTrackClick: true,
    });
    await flushPromises();

    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const vmWithPlay = listing.vm as unknown as {
      playListingFromItem: (item: Track, x: number, y: number) => Promise<void>;
    };
    await vmWithPlay.playListingFromItem(clicked, 0, 0);

    expect(mockPlayMedia).not.toHaveBeenCalled();
    expect(mockToastError).toHaveBeenCalledWith("play_failed");
    consoleError.mockRestore();
  });
});
