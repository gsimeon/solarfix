import { apiFetch } from '../lib/apiAuth';
import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Minus,
  Package,
  Plus,
  Truck,
  Upload,
} from 'lucide-react';
import { VanInventoryItem } from '../shared/solarData';

interface VanInventoryAndImportPanelProps {
  vanInventory: VanInventoryItem[];
  onRefreshState: () => void;
}

const SAMPLE_CSV = `siteId,customerName,city,region,preferredLanguage,inverterBrand,inverterModel,systemSizeKw,gridStandard,phone
CA-9402,Hannah Brooks,San Diego,NA,en,Enphase,IQ8M Microinverter,9.2,IEEE 1547 · 240V/60Hz,+1 (619) 555-0148
FR-4390,Julien Bernard,Bordeaux,EU,fr,SMA,Sunny Tripower 8.0,8.4,UTE C 15-712-1 · 230V/50Hz,+33 5 56 00 12 44
BR-8290,Marina Costa,Curitiba,LATAM,pt-br,Fronius,Primo 8.2-1,7.8,ANEEL REN 1000 · 220V/60Hz,+55 41 99120-3341`;

export const VanInventoryAndImportPanel: React.FC<VanInventoryAndImportPanelProps> = ({
  vanInventory,
  onRefreshState,
}) => {
  const [selectedTruck, setSelectedTruck] = useState<string>('ALL');
  const [adjustingId, setAdjustingId] = useState<string | null>(null);
  const [showAddPart, setShowAddPart] = useState(false);
  const [newSku, setNewSku] = useState('');
  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState<VanInventoryItem['category']>('connector');
  const [newTruck, setNewTruck] = useState('Van-01 · SF Bay');
  const [newQty, setNewQty] = useState('4');
  const [newMin, setNewMin] = useState('2');
  const [newBrands, setNewBrands] = useState('Universal');
  const [addingPart, setAddingPart] = useState(false);
  const [inventoryError, setInventoryError] = useState<string | null>(null);

  const [csvText, setCsvText] = useState('');
  const [importing, setImporting] = useState(false);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const trucks = useMemo(() => {
    const uniq = Array.from(new Set(vanInventory.map((i) => i.truckId)));
    return uniq.sort();
  }, [vanInventory]);

  const filteredInventory = useMemo(() => {
    if (selectedTruck === 'ALL') return vanInventory;
    return vanInventory.filter((i) => i.truckId === selectedTruck);
  }, [vanInventory, selectedTruck]);

  const lowStockCount = vanInventory.filter((i) => i.quantity <= i.minStock).length;

  const previewRowCount = useMemo(() => {
    const lines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return 0;
    const first = lines[0].toLowerCase();
    return first.includes('siteid') || first.includes('site_id')
      ? Math.max(0, lines.length - 1)
      : lines.length;
  }, [csvText]);

  const handleAdjustStock = async (itemId: string, delta: number) => {
    setAdjustingId(itemId);
    setInventoryError(null);
    try {
      const res = await apiFetch(`/api/inventory/${encodeURIComponent(itemId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ delta }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setInventoryError(err.error || 'Could not update stock count.');
        return;
      }
      onRefreshState();
    } catch {
      setInventoryError('Network error while updating stock count.');
    } finally {
      setAdjustingId(null);
    }
  };

  const handleAddPart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSku.trim() || !newName.trim()) return;
    setAddingPart(true);
    setInventoryError(null);
    try {
      const res = await apiFetch('/api/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sku: newSku,
          partName: newName,
          category: newCategory,
          truckId: newTruck,
          quantity: Number(newQty) || 0,
          minStock: Number(newMin) || 1,
          unitCostUsd: 0,
          compatibleBrands: newBrands,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setInventoryError(err.error || 'Could not add spare part.');
        return;
      }
      setNewSku('');
      setNewName('');
      setShowAddPart(false);
      onRefreshState();
    } catch {
      setInventoryError('Network error while adding spare part.');
    } finally {
      setAddingPart(false);
    }
  };

  const handleDownloadTemplate = () => {
    const blob = new Blob([SAMPLE_CSV], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'solarfix_oem_sites_template.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCsvFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvText(reader.result);
        setImportError(null);
        setImportNotice(null);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleImportCsv = async () => {
    if (!csvText.trim()) return;
    setImporting(true);
    setImportNotice(null);
    setImportError(null);
    try {
      const res = await apiFetch('/api/sites/import-csv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csvText }),
      });
      const data = (await res.json()) as {
        created?: number;
        updated?: number;
        skipped?: string[];
        error?: string;
      };
      if (!res.ok) {
        setImportError(data.error || 'CSV import failed.');
        return;
      }
      setImportNotice(
        `Imported ${data.created ?? 0} new site${data.created === 1 ? '' : 's'} and updated ${
          data.updated ?? 0
        }${data.skipped?.length ? ` (${data.skipped.length} skipped)` : ''}. Map updated.`
      );
      setCsvText('');
      onRefreshState();
    } catch {
      setImportError('Network error during CSV import.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Van Parts Inventory */}
      <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Truck className="w-4 h-4 text-amber-600 shrink-0" />
              <h3 className="text-sm font-bold text-slate-900">
                Dispatch Van Parts Inventory
              </h3>
              {lowStockCount > 0 && (
                <span className="text-xs font-mono font-semibold text-red-700">
                  · {lowStockCount} low stock
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Track spare inverters, breakers, connectors, and CT sensors carried on field trucks.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <select
              aria-label="Filter by dispatch truck"
              value={selectedTruck}
              onChange={(e) => setSelectedTruck(e.target.value)}
              className="h-8 px-2.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-700"
            >
              <option value="ALL">All Trucks</option>
              {trucks.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setShowAddPart((prev) => !prev)}
              className="h-8 px-3 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 text-amber-400" />
              Add Part
            </button>
          </div>
        </div>

        {inventoryError && (
          <p className="px-6 py-2 text-xs text-red-600 bg-red-50 border-b border-red-100">
            {inventoryError}
          </p>
        )}

        {showAddPart && (
          <form
            onSubmit={(e) => void handleAddPart(e)}
            className="px-6 py-3.5 bg-slate-50 border-b border-slate-200 grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs"
          >
            <input
              type="text"
              required
              placeholder="SKU (e.g. MC4-1500)"
              value={newSku}
              onChange={(e) => setNewSku(e.target.value)}
              className="h-8 px-2.5 bg-white border border-slate-200 rounded-md"
            />
            <input
              type="text"
              required
              placeholder="Part name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="h-8 px-2.5 bg-white border border-slate-200 rounded-md col-span-1 sm:col-span-2"
            />
            <select
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value as VanInventoryItem['category'])}
              className="h-8 px-2 bg-white border border-slate-200 rounded-md"
            >
              <option value="inverter">Inverter</option>
              <option value="breaker">Breaker / Fuse</option>
              <option value="connector">Connector</option>
              <option value="battery">Battery</option>
              <option value="sensor">CT Sensor</option>
            </select>
            <input
              type="text"
              value={newTruck}
              onChange={(e) => setNewTruck(e.target.value)}
              placeholder="Truck ID"
              className="h-8 px-2.5 bg-white border border-slate-200 rounded-md"
            />
            <input
              type="text"
              value={newBrands}
              onChange={(e) => setNewBrands(e.target.value)}
              placeholder="Compatible OEM"
              className="h-8 px-2.5 bg-white border border-slate-200 rounded-md"
            />
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                min={0}
                value={newQty}
                onChange={(e) => setNewQty(e.target.value)}
                aria-label="Quantity"
                className="w-16 h-8 px-2 bg-white border border-slate-200 rounded-md font-mono"
              />
              <input
                type="number"
                min={0}
                value={newMin}
                onChange={(e) => setNewMin(e.target.value)}
                aria-label="Minimum stock"
                className="w-16 h-8 px-2 bg-white border border-slate-200 rounded-md font-mono"
                title="Min stock alert threshold"
              />
            </div>
            <button
              type="submit"
              disabled={addingPart}
              className="h-8 px-3 rounded-md bg-amber-600 hover:bg-amber-700 text-white font-semibold"
            >
              {addingPart ? 'Saving…' : 'Save SKU'}
            </button>
          </form>
        )}

        <div className="overflow-x-auto flex-1">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                <th className="py-2.5 px-6">Part &amp; SKU</th>
                <th className="py-2.5 px-4">Truck</th>
                <th className="py-2.5 px-4">State</th>
                <th className="py-2.5 px-6 text-right">On Hand</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredInventory.map((item) => {
                const isLow = item.quantity <= item.minStock;
                return (
                  <tr key={item.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-6">
                      <div className="font-semibold text-slate-900">{item.partName}</div>
                      <div className="font-mono text-slate-500 mt-0.5">
                        {item.sku} · {item.compatibleBrands}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                      {item.truckId}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {isLow ? (
                        <span className="inline-flex items-center gap-1 font-semibold text-red-700">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          Low Stock (min {item.minStock})
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                          <Package className="w-3.5 h-3.5" />
                          In Stock
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-6 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={adjustingId === item.id || item.quantity <= 0}
                          onClick={() => void handleAdjustStock(item.id, -1)}
                          className="w-7 h-7 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 inline-flex items-center justify-center"
                          aria-label={`Remove one ${item.partName}`}
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="w-7 text-center font-mono font-bold tabular-nums text-slate-900">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          disabled={adjustingId === item.id}
                          onClick={() => void handleAdjustStock(item.id, 1)}
                          className="w-7 h-7 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 inline-flex items-center justify-center"
                          aria-label={`Add one ${item.partName}`}
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Bulk OEM Site CSV Import */}
      <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4 flex flex-col">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <Upload className="w-4 h-4 text-amber-600 shrink-0" />
              <h3 className="text-sm font-bold text-slate-900">
                Bulk OEM Fleet CSV Import
              </h3>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Onboard up to 100 sites at once. New rows plot automatically on the Global Fleet Map.
            </p>
          </div>
          <button
            type="button"
            onClick={handleDownloadTemplate}
            className="h-8 px-2.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 text-slate-500" />
            Template
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="h-8 px-3 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 font-medium text-slate-700 inline-flex items-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5 text-amber-600" />
            Choose CSV File
          </button>
          <button
            type="button"
            onClick={() => {
              setCsvText(SAMPLE_CSV);
              setImportError(null);
              setImportNotice(null);
            }}
            className="h-8 px-3 rounded-md border border-slate-200 bg-white hover:bg-slate-50 font-medium text-slate-700"
          >
            Load Sample Batch (3)
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={handleCsvFile}
          />
        </div>

        <textarea
          rows={6}
          value={csvText}
          onChange={(e) => setCsvText(e.target.value)}
          placeholder="siteId,customerName,city,region,preferredLanguage,inverterBrand,inverterModel,systemSizeKw,gridStandard,phone"
          className="w-full p-3 text-[11px] font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-800 placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 flex-1"
        />

        {importError && <p className="text-xs text-red-600 font-medium">{importError}</p>}
        {importNotice && <p className="text-xs text-emerald-700 font-medium">{importNotice}</p>}

        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="text-xs font-mono text-slate-500 tabular-nums">
            {previewRowCount} site row{previewRowCount === 1 ? '' : 's'} ready
          </span>
          <button
            type="button"
            disabled={importing || previewRowCount === 0}
            onClick={() => void handleImportCsv()}
            className="h-9 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5 text-amber-400" />
            {importing ? 'Importing…' : 'Import Sites'}
          </button>
        </div>
      </div>
    </div>
  );
};
