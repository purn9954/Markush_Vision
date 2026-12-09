import { createContext, ReactNode, useContext, useState } from "react";
import {
  CoAppearancePair,
  DuplicateSuggestion,
  FaceCompareResponse,
  PersonRecord,
  SearchFaceResult,
} from "../api";

export interface SavedMatchItem {
  id: string;
  filename: string;
  mediaType: "image" | "video";
  framesAnalyzed?: number;
  frameWidth?: number | null;
  frameHeight?: number | null;
  previewUrl: string;
  faces: SearchFaceResult[];
  error?: string;
}

export interface MatchPageSavedState {
  items: SavedMatchItem[];
  selectedFaceByItem: Record<string, number | null>;
  resultFilter: "all" | "matched" | "unmatched";
  viewMode: "split" | "table";
  sortMode: "order" | "similarity" | "timestamp";
}

export interface ComparePageSavedState {
  modeA: "file" | "person";
  modeB: "file" | "person";
  fileA: File | null;
  fileB: File | null;
  previewA: string | null;
  previewB: string | null;
  personA: PersonRecord | null;
  personB: PersonRecord | null;
  result: FaceCompareResponse | null;
  selectedA: number;
  selectedB: number;
}

export interface SearchPageSavedState {
  query: string;
  results: PersonRecord[];
}

export interface PersonsPageSavedState {
  filter: "all" | "named" | "unnamed" | "documented";
  sort: "recent" | "most_faces" | "name_az";
  view: "grid" | "list";
  suggestions: DuplicateSuggestion[] | null;
  coAppearances: CoAppearancePair[] | null;
}

interface PageStateContextValue {
  matchState: MatchPageSavedState;
  setMatchState: React.Dispatch<React.SetStateAction<MatchPageSavedState>>;
  compareState: ComparePageSavedState;
  setCompareState: React.Dispatch<React.SetStateAction<ComparePageSavedState>>;
  searchState: SearchPageSavedState;
  setSearchState: React.Dispatch<React.SetStateAction<SearchPageSavedState>>;
  personsState: PersonsPageSavedState;
  setPersonsState: React.Dispatch<React.SetStateAction<PersonsPageSavedState>>;
}

const PageStateContext = createContext<PageStateContextValue | null>(null);

export function PageStateProvider({ children }: { children: ReactNode }) {
  const [matchState, setMatchState] = useState<MatchPageSavedState>({
    items: [],
    selectedFaceByItem: {},
    resultFilter: "all",
    viewMode: "split",
    sortMode: "order",
  });

  const [compareState, setCompareState] = useState<ComparePageSavedState>({
    modeA: "file",
    modeB: "file",
    fileA: null,
    fileB: null,
    previewA: null,
    previewB: null,
    personA: null,
    personB: null,
    result: null,
    selectedA: 0,
    selectedB: 0,
  });

  const [searchState, setSearchState] = useState<SearchPageSavedState>({
    query: "",
    results: [],
  });

  const [personsState, setPersonsState] = useState<PersonsPageSavedState>({
    filter: "all",
    sort: "recent",
    view: "grid",
    suggestions: null,
    coAppearances: null,
  });

  return (
    <PageStateContext.Provider
      value={{
        matchState,
        setMatchState,
        compareState,
        setCompareState,
        searchState,
        setSearchState,
        personsState,
        setPersonsState,
      }}
    >
      {children}
    </PageStateContext.Provider>
  );
}

export function usePageState() {
  const ctx = useContext(PageStateContext);
  if (!ctx) throw new Error("usePageState must be used inside PageStateProvider");
  return ctx;
}

