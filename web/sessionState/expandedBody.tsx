import { createContext, type ReactNode, useContext } from 'react';

import type { Draft } from '../api';
import type { Expanded } from './reviewFocus';

export type ExpandedBody = (draft: Draft, show: Expanded['show']) => ReactNode;

const Body = createContext<ExpandedBody>(() => null);
export const ExpandedBodyProvider = Body.Provider;
export const useExpandedBody = (): ExpandedBody => useContext(Body);
