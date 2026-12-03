export const VM_SETUP_SOURCES = Object.freeze({
  windows: Object.freeze({ label: 'Microsoft Windows 11', url: 'https://www.microsoft.com/software-download/windows11' }),
  linux: Object.freeze({ label: 'Ubuntu Linux', url: 'https://ubuntu.com/download/desktop' }),
  android: Object.freeze({ label: 'Android Emulator', url: 'https://developer.android.com/studio/run/managing-avds' }),
  steamos: Object.freeze({ label: 'Valve SteamOS installation and repair', url: 'https://help.steampowered.com/en/faqs/view/65B4-2AA3-5F37-4227' }),
  custom: Object.freeze({ label: 'Custom VM image', url: '' })
});

export const isVmSystem = os => typeof os === 'string' && Object.hasOwn(VM_SETUP_SOURCES, os);

export function normalizeVmRequirement(value) {
  const name = typeof value?.name === 'string' ? value.name.trim() : '';
  const os = typeof value?.os === 'string' ? value.os.trim().toLowerCase() : '';
  if (!name || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('Enter an application name of 1–100 characters.');
  if (!isVmSystem(os)) throw new Error('Choose a guest operating system.');
  return { name, os };
}

export function routeVmRequirement(requirement, guests) {
  if (!requirement || !isVmSystem(requirement.os)) throw new Error('The application’s operating system requirement is invalid.');
  const matches = (Array.isArray(guests) ? guests : []).filter(item => !item?.unavailable && item?.os === requirement.os);
  const guest = matches.find(item => item.running) || matches[0];
  if (guest) return { status: 'available', guest };
  return { status: 'setup-required', os: requirement.os, source: VM_SETUP_SOURCES[requirement.os] };
}
