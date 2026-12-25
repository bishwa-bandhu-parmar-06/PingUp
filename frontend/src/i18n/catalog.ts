/** Every namespace of app strings. Keys are used as t('<namespace>.<key>'). */
import accountExtras from './strings/accountExtras';
import auth from './strings/auth';
import bubble from './strings/bubble';
import callScreen from './strings/callScreen';
import callExtras from './strings/callExtras';
import callTelecom from './strings/callTelecom';
import calls from './strings/calls';
import chat from './strings/chat';
import common from './strings/common';
import communities from './strings/communities';
import composer from './strings/composer';
import contacts from './strings/contacts';
import errors from './strings/errors';
import events from './strings/events';
import features from './strings/features';
import groups from './strings/groups';
import language from './strings/language';
import misc from './strings/misc';
import more from './strings/more';
import msgExtras from './strings/msgExtras';
import msgScreens from './strings/msgScreens';
import names from './strings/names';
import notify from './strings/notify';
import onboarding from './strings/onboarding';
import prefs from './strings/prefs';
import privacy from './strings/privacy';
import security from './strings/security';
import status from './strings/status';
import storage from './strings/storage';
import store from './strings/store';
import tabs from './strings/tabs';

export const catalog = {
  accountExtras, auth, bubble, callExtras, callScreen, callTelecom, calls, chat, common, communities, composer, contacts, errors, events, features, groups, language, misc, more, msgExtras, msgScreens,
  names, notify, onboarding, prefs, privacy, security, status, storage, store, tabs,
};
export type Catalog = typeof catalog;
