/**
 * PaymentMethodsManager — CRUD for payment methods (venmo, zelle, etc.).
 * Extracted from InvoicingTab to be reused on the Settings page.
 */
import { useState, useRef, useEffect, useId } from 'react';
import { PAYMENT_METHOD_TYPES, getPaymentMethodIcon, getPaymentMethodDetail } from '../../lib/formatting.js';
import { isValidE164 } from '../../lib/validation.js';
import ActionMenu, { ActionMenuItem } from './ActionMenu.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
import Dialog from './Dialog.jsx';
import Icon from './Icon.jsx';

/**
 * @param {{ settings: Object, readOnly: boolean, onUpdate: (methods: Array) => void, embedded?: boolean }} props
 * embedded — inside a dialog that already carries the "Payment Methods" title:
 * no card and no heading of its own.
 */
export default function PaymentMethodsManager({ settings, readOnly, onUpdate, embedded = false }) {
    const methods = settings.paymentMethods || [];
    const sortedMethods = methods.slice().sort((a, b) => {
        if (a.preferred && !b.preferred) return -1;
        if (!a.preferred && b.preferred) return 1;
        return a.label.localeCompare(b.label);
    });
    const [editTarget, setEditTarget] = useState(null);
    const [deleteTarget, setDeleteTarget] = useState(null);
    const [newType, setNewType] = useState('');
    const headingId = useId();

    function toggleEnabled(methodId) {
        onUpdate(methods.map(m =>
            m.id === methodId ? { ...m, enabled: !m.enabled } : m
        ));
    }

    function setPreferred(methodId) {
        onUpdate(methods.map(m => ({ ...m, preferred: m.id === methodId })));
    }

    function removeMethod() {
        if (!deleteTarget) return;
        onUpdate(methods.filter(m => m.id !== deleteTarget.id));
        setDeleteTarget(null);
    }

    function saveEdit(updated) {
        onUpdate(methods.map(m => m.id === updated.id ? updated : m));
        setEditTarget(null);
    }

    const configuredTypes = new Set(methods.map(m => m.type));
    const availableTypes = Object.entries(PAYMENT_METHOD_TYPES).filter(([key]) => !configuredTypes.has(key));
    const selectedType = availableTypes.some(([key]) => key === newType) ? newType : availableTypes[0]?.[0];
    const otherLabels = availableTypes.filter(([key]) => key !== selectedType).map(([, val]) => val.label);

    function addMethod() {
        const typeDef = PAYMENT_METHOD_TYPES[selectedType];
        const method = {
            id: 'pm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
            type: selectedType,
            label: typeDef ? typeDef.label : selectedType,
            enabled: true,
            preferred: false,
            email: '', phone: '', handle: '', url: '', instructions: '',
            name: '', address: ''
        };
        onUpdate([...methods, method]);
    }

    const Wrapper = embedded ? 'div' : 'section';

    return (
        <Wrapper
            className={'pm-manager' + (embedded ? '' : ' settings-card')}
            aria-labelledby={embedded ? undefined : headingId}
        >
            {!embedded && <h2 className="settings-eyebrow" id={headingId}>Payment Methods</h2>}
            <p className="settings-hint">
                Shown on invoices and share pages. Hidden methods stay configured but are not shown.
            </p>

            {methods.length === 0 ? (
                <p className="invoicing-empty">No payment methods configured yet.</p>
            ) : (
                <ul className="payment-methods-list">
                    {sortedMethods.map(method => (
                        <li key={method.id} className={'payment-method-item' + (method.enabled ? '' : ' payment-method-disabled')}>
                            <div className="payment-method-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: getPaymentMethodIcon(method.type) }} />
                            <div className="payment-method-info">
                                <div className="payment-method-name">
                                    <strong>{method.label}</strong>
                                    {method.preferred && (
                                        <span className="pm-chip pm-chip--preferred"><Icon name="star" />Preferred</span>
                                    )}
                                    {(method.qrCode || method.hasQrCode) && (
                                        <span className="pm-chip"><Icon name="qrCode" />QR code</span>
                                    )}
                                </div>
                                <span className="payment-method-detail">{getPaymentMethodDetail(method)}</span>
                            </div>
                            {readOnly ? (
                                <span className="payment-method-state">{method.enabled ? 'Shown' : 'Hidden'}</span>
                            ) : (
                                <>
                                    <div className="payment-method-controls">
                                        <span className="payment-method-prefer">
                                            {!method.preferred && (
                                                <button
                                                    type="button"
                                                    className="pm-prefer-btn"
                                                    aria-label={'Set preferred: ' + method.label}
                                                    onClick={e => {
                                                        // This button goes away with the change, so focus
                                                        // moves to the row's switch first.
                                                        e.currentTarget.closest('li').querySelector('[role="switch"]').focus();
                                                        setPreferred(method.id);
                                                    }}
                                                >
                                                    Set preferred
                                                </button>
                                            )}
                                        </span>
                                        <label className="payment-method-toggle">
                                            <input
                                                type="checkbox"
                                                role="switch"
                                                aria-label={method.label}
                                                checked={method.enabled}
                                                onChange={() => toggleEnabled(method.id)}
                                            />
                                            <span className="toggle-label">{method.enabled ? 'Shown' : 'Hidden'}</span>
                                        </label>
                                    </div>
                                    <div className="payment-method-menu">
                                        <ActionMenu label={'Actions for ' + method.label} keyboard>
                                            <ActionMenuItem onClick={() => setEditTarget({ ...method })}>
                                                Edit
                                            </ActionMenuItem>
                                            <ActionMenuItem onClick={() => setDeleteTarget(method)} danger>
                                                Remove
                                            </ActionMenuItem>
                                        </ActionMenu>
                                    </div>
                                </>
                            )}
                        </li>
                    ))}
                </ul>
            )}

            {!readOnly && (availableTypes.length === 0 ? (
                <p className="payment-method-all-configured">All payment methods configured.</p>
            ) : (
                <div className="payment-method-add">
                    <select
                        className="composer-input"
                        aria-label="Payment method type"
                        value={selectedType}
                        onChange={e => setNewType(e.target.value)}
                    >
                        {availableTypes.map(([key, val]) => (
                            <option key={key} value={key}>{val.label}</option>
                        ))}
                    </select>
                    <button type="button" className="btn btn-sm btn-ink" onClick={addMethod}>
                        Add Payment Method
                    </button>
                    {otherLabels.length > 0 && (
                        <span className="payment-method-also">{alsoAvailable(otherLabels)}</span>
                    )}
                </div>
            ))}

            <ConfirmDialog
                open={deleteTarget !== null}
                title="Remove Payment Method"
                message={deleteTarget ? 'Remove ' + deleteTarget.label + '?' : ''}
                confirmLabel="Remove"
                destructive
                onConfirm={removeMethod}
                onCancel={() => setDeleteTarget(null)}
            />

            {editTarget && (
                <PaymentMethodEditDialog
                    method={editTarget}
                    onSave={saveEdit}
                    onCancel={() => setEditTarget(null)}
                />
            )}
        </Wrapper>
    );
}

function alsoAvailable(labels) {
    if (labels.length === 1) return labels[0] + ' is also available.';
    return labels.slice(0, -1).join(', ') + ' and ' + labels[labels.length - 1] + ' are also available.';
}

// ── Payment Method Edit Dialog ──────────────────────────────────────

function PaymentMethodEditDialog({ method, onSave, onCancel }) {
    const [fields, setFields] = useState({ ...method });
    // { field, message }: the one field a failed save names, or null.
    const [error, setError] = useState(null);
    const idPrefix = useId();
    const fieldId = key => idPrefix + key;
    const errorId = idPrefix + 'error';
    const qrInputRef = useRef(null);
    const typeDef = PAYMENT_METHOD_TYPES[method.type] || { fields: ['url', 'instructions'] };

    // A new error object per failed save, so a repeated Save refocuses the field.
    useEffect(() => {
        if (error) document.getElementById(idPrefix + error.field)?.focus();
    }, [error, idPrefix]);

    function update(key, value) {
        setFields(prev => ({ ...prev, [key]: value }));
        setError(null);
    }

    function handleSave(e) {
        e.preventDefault();
        setError(null);

        const label = (fields.label || '').trim();
        const defaultLabel = (PAYMENT_METHOD_TYPES[method.type] || PAYMENT_METHOD_TYPES.other).label;
        const validated = { ...fields, label: label || defaultLabel };

        if (method.type === 'check') {
            if (!(validated.address || '').trim()) {
                setError({ field: 'address', message: 'Mailing address is required for check payments' });
                return;
            }
            validated.address = (validated.address || '').trim();
            validated.name = (validated.name || '').trim();
        }

        const phone = (validated.phone || '').trim();
        if (phone && !isValidE164(phone)) {
            setError({ field: 'phone', message: 'Phone must be in E.164 format (e.g., +14155551212)' });
            return;
        }
        validated.phone = phone;

        const url = (validated.url || '').trim();
        if (url && !/^https?:\/\//i.test(url)) {
            setError({ field: 'url', message: 'URL must start with http:// or https://' });
            return;
        }
        validated.url = url;

        if (validated.email) validated.email = validated.email.trim();
        if (validated.handle) validated.handle = validated.handle.trim();
        if (validated.instructions) validated.instructions = validated.instructions.trim();

        onSave(validated);
    }

    const fieldDefs = {
        handle: { label: 'Handle / Username', placeholder: '@username' },
        email: { label: 'Email', placeholder: 'email@example.com', type: 'email' },
        phone: { label: 'Phone', placeholder: '+14155551212', type: 'tel' },
        url: { label: 'URL / Link', placeholder: 'https://', type: 'url' },
        name: { label: 'Payee Name', placeholder: 'Full name for the check' },
        address: { label: 'Mailing Address', placeholder: '123 Main St\nCity, ST 12345', multiline: true },
        instructions: { label: 'Instructions (optional)', placeholder: 'Additional payment instructions...' }
    };

    return (
        <Dialog
            onClose={onCancel}
            title={<>Edit {method.label}</>}
            onSubmit={handleSave}
            footer={(
                <>
                    <button type="button" className="btn btn-sm btn-header-secondary" onClick={onCancel}>Cancel</button>
                    <button type="submit" className="btn btn-sm btn-ink">Save</button>
                </>
            )}
        >
            <div className="payment-dialog-fields pm-dialog-fields">
                <div className="payment-field-group">
                    <label htmlFor={fieldId('label')}>Display label</label>
                    <input
                        id={fieldId('label')}
                        className="composer-input"
                        value={fields.label}
                        onChange={e => update('label', e.target.value)}
                    />
                </div>
                {typeDef.fields.map(f => {
                    const def = fieldDefs[f] || { label: f, placeholder: '' };
                    const invalid = error?.field === f;
                    const shared = {
                        id: fieldId(f),
                        className: 'composer-input',
                        placeholder: def.placeholder,
                        value: fields[f] || '',
                        onChange: e => update(f, e.target.value),
                        'aria-invalid': invalid || undefined,
                        'aria-describedby': invalid ? errorId : undefined
                    };
                    return (
                        <div key={f} className="payment-field-group">
                            <label htmlFor={fieldId(f)}>{def.label}</label>
                            {(f === 'instructions' || def.multiline)
                                ? <textarea rows={2} {...shared} />
                                : <input type={def.type || 'text'} {...shared} />}
                            {invalid && <p className="composer-error" id={errorId} role="alert">{error.message}</p>}
                        </div>
                    );
                })}
                <div className="payment-field-group">
                    <label htmlFor={fieldId('qr')}>QR code (optional)</label>
                    <div className="pm-qr-preview">
                        {fields.qrCode && <img src={fields.qrCode} alt="QR code preview" className="pm-qr-image" />}
                        <div className="pm-qr-side">
                            <div className="pm-qr-actions">
                                <button type="button" className="btn btn-sm btn-secondary" onClick={() => qrInputRef.current && qrInputRef.current.click()}>
                                    {fields.qrCode ? 'Replace' : 'Upload QR Code'}
                                </button>
                                {fields.qrCode && (
                                    <button type="button" className="btn btn-sm btn-tertiary pm-qr-remove" onClick={e => {
                                        // Remove goes away; Upload takes its place beside it.
                                        e.currentTarget.parentElement.firstElementChild.focus();
                                        setFields(prev => ({ ...prev, qrCode: '', hasQrCode: false }));
                                    }}>
                                        Remove
                                    </button>
                                )}
                            </div>
                            <p className="settings-hint">PNG or JPEG. Shown on the share page behind “Show QR Code”.</p>
                            {!fields.qrCode && fields.hasQrCode && (
                                <p className="settings-hint">A QR code is recorded for this method, but its image isn’t loaded here. Upload it again to replace it.</p>
                            )}
                        </div>
                    </div>
                    <input
                        id={fieldId('qr')}
                        ref={qrInputRef}
                        type="file"
                        accept="image/png,image/jpeg"
                        className="pm-qr-input"
                        onChange={e => {
                            const file = e.target.files && e.target.files[0];
                            if (!file) return;
                            const reader = new FileReader();
                            reader.onload = () => {
                                setFields(prev => ({ ...prev, qrCode: reader.result, hasQrCode: true }));
                            };
                            reader.readAsDataURL(file);
                            e.target.value = '';
                        }}
                    />
                </div>
            </div>
            {/* A phone or URL stored on a type that has no such field still blocks the save. */}
            {error && !typeDef.fields.includes(error.field) && <p className="composer-error" role="alert">{error.message}</p>}
        </Dialog>
    );
}
