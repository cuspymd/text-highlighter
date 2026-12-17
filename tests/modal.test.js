import { showConfirmModal, showAlertModal, createLocalizedModalHelpers } from '../shared/modal.js';

describe('shared modal', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('resolves true when confirm is clicked', async () => {
    const promise = showConfirmModal({ message: 'Delete it?' });
    expect(document.querySelector('.custom-modal')).not.toBeNull();

    document.querySelector('.modal-confirm').click();

    await expect(promise).resolves.toBe(true);
    expect(document.querySelector('.custom-modal')).toBeNull();
  });

  it('resolves false when cancel is clicked', async () => {
    const promise = showConfirmModal({ message: 'Delete it?' });
    document.querySelector('.modal-cancel').click();

    await expect(promise).resolves.toBe(false);
    expect(document.querySelector('.custom-modal')).toBeNull();
  });

  it('resolves false when overlay is clicked', async () => {
    const promise = showConfirmModal({ message: 'Delete it?' });
    document.querySelector('.modal-overlay').click();

    await expect(promise).resolves.toBe(false);
    expect(document.querySelector('.custom-modal')).toBeNull();
  });

  it('resolves false on Escape key for confirm modal', async () => {
    const promise = showConfirmModal({ message: 'Delete it?' });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    await expect(promise).resolves.toBe(false);
    expect(document.querySelector('.custom-modal')).toBeNull();
  });

  it('marks the confirm button as dangerous only when asked to', async () => {
    const plain = showConfirmModal({ message: 'Continue?' });
    expect(document.querySelector('.modal-confirm').classList.contains('modal-danger')).toBe(false);
    document.querySelector('.modal-cancel').click();
    await plain;

    const danger = showConfirmModal({ message: 'Delete it?', danger: true });
    expect(document.querySelector('.modal-confirm').classList.contains('modal-danger')).toBe(true);
    document.querySelector('.modal-confirm').click();
    await expect(danger).resolves.toBe(true);
  });

  it('passes danger through the localized helper', async () => {
    const { showConfirmModal: localized } = createLocalizedModalHelpers(key => key);
    const promise = localized('Delete it?', { danger: true });

    const confirm = document.querySelector('.modal-confirm');
    expect(confirm.classList.contains('modal-danger')).toBe(true);
    expect(confirm.textContent).toBe('ok');
    confirm.click();
    await expect(promise).resolves.toBe(true);
  });

  it('lets the localized confirm name its own button', async () => {
    const { showConfirmModal: localized } = createLocalizedModalHelpers(key => key);
    const promise = localized('Copy instead?', { confirmText: 'Copy' });

    const confirm = document.querySelector('.modal-confirm');
    expect(confirm.textContent).toBe('Copy');
    expect(document.querySelector('.modal-cancel').textContent).toBe('cancel');
    confirm.click();
    await expect(promise).resolves.toBe(true);
  });

  it('resolves on OK click for alert modal', async () => {
    const promise = showAlertModal({ message: 'Done.' });
    expect(document.querySelector('.custom-modal')).not.toBeNull();

    document.querySelector('.modal-confirm').click();

    await expect(promise).resolves.toBeUndefined();
    expect(document.querySelector('.custom-modal')).toBeNull();
  });

  it('resolves on Escape key for alert modal', async () => {
    const promise = showAlertModal({ message: 'Done.' });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    await expect(promise).resolves.toBeUndefined();
    expect(document.querySelector('.custom-modal')).toBeNull();
  });
});
