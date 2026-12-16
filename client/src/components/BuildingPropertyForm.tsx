import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy, Plus, Trash2 } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { useLanguage } from "@/contexts/language-context";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AddressValidator } from "./AddressValidator";
import { PropertyDocumentsPanel } from "./PropertyDocumentsPanel";
import { ALL_CITIES } from "@/utils/neighborhoods";
import {
  FEATURE_GROUPS,
  FLOOR_LEVELS,
  UNIT_PROPERTY_TYPES,
  duplicateUnitDraft,
  fieldVisible,
  resolveFormPresentation,
  validateBuildingUnits,
  type BuildingUnitDraft,
} from "@shared/property-form-rules";
import type { AgencyBusinessType } from "@shared/schema";

const housingTypes = [
  "Pisos",
  "Áticos",
  "Dúplex",
  "Casa o chalet independiente",
  "Casa o chalet adosado",
  "Casa o chalet pareado",
] as const;

type BuildingDraft = {
  reference?: string;
  address?: string;
  locality?: string;
  streetName?: string;
  streetNumber?: string;
  latitude?: number | null;
  longitude?: number | null;
  hideAddress?: boolean;
  neighborhood?: string;
  city?: string | null;
  district?: string | null;
  numberOfFloors?: number | string | null;
  additionalInformation?: string | null;
  features?: string[];
  type?: string;
};

type UnitRow = BuildingUnitDraft & { clientKey: string };

function newUnit(): UnitRow {
  return {
    clientKey: crypto.randomUUID(),
    reference: "",
    type: "Vivienda",
    planta: "Bajo",
    puerta: "",
    superficie: null,
    features: [],
    availability: "Inmediatamente",
    isDraft: false,
    isActive: false,
  };
}

export function BuildingPropertyForm({
  initialBuilding,
  initialUnits = [],
  propertyUuid,
  businessType,
  onClose,
  onChangeType,
}: {
  initialBuilding?: BuildingDraft | null;
  initialUnits?: BuildingUnitDraft[];
  propertyUuid?: string | null;
  businessType?: AgencyBusinessType | null;
  onClose: () => void;
  onChangeType?: (type: string, building: BuildingDraft, units: UnitRow[]) => void;
}) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<"edit" | "review">("edit");
  const [savedUuid, setSavedUuid] = useState<string | null>(propertyUuid ?? null);
  const [building, setBuilding] = useState<BuildingDraft>({
    reference: initialBuilding?.reference ?? "",
    address: initialBuilding?.address ?? "",
    locality: initialBuilding?.locality ?? "",
    streetName: initialBuilding?.streetName ?? "",
    streetNumber: initialBuilding?.streetNumber ?? "",
    latitude: initialBuilding?.latitude ?? null,
    longitude: initialBuilding?.longitude ?? null,
    hideAddress: initialBuilding?.hideAddress ?? true,
    neighborhood: initialBuilding?.neighborhood ?? "",
    city: initialBuilding?.city ?? null,
    district: initialBuilding?.district ?? null,
    numberOfFloors: initialBuilding?.numberOfFloors ?? "",
    additionalInformation: initialBuilding?.additionalInformation ?? "",
    features: initialBuilding?.features ?? [],
    type: "Edificios",
  });
  const [units, setUnits] = useState<UnitRow[]>(
    initialUnits.length > 0
      ? initialUnits.map((unit) => ({ ...unit, clientKey: unit.uuid || crypto.randomUUID(), features: unit.features ?? [] }))
      : [newUnit()],
  );

  const presentation = resolveFormPresentation({ businessType, propertyType: "Edificios", showAllDetails: false });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const errors = validateBuildingUnits(units);
      if (!building.address || !building.neighborhood) {
        throw new Error(t("propertyForm.validation.address_required"));
      }
      if (units.length === 0 || errors.length > 0) {
        throw new Error(errors.length ? t("propertyForm.toast.required_fields") : t("propertyForm.building.empty_units"));
      }
      const payload = {
        building: {
          ...building,
          numberOfFloors: building.numberOfFloors === "" || building.numberOfFloors == null
            ? null
            : Number(building.numberOfFloors),
          type: "Edificios",
        },
        units: units.map((unit) => {
          const { clientKey, uuid, isActive, isDraft, managementStatus, ...fields } = unit;
          return uuid
            ? { ...fields, uuid }
            : { ...fields, isDraft: false, isActive: false };
        }),
      };
      if (savedUuid) return apiRequest("PATCH", `/api/properties/${savedUuid}/building`, payload);
      return apiRequest("POST", "/api/properties/buildings", payload);
    },
    onSuccess: (result) => {
      setSavedUuid(result.building.uuid);
      setUnits((result.units || []).map((unit: BuildingUnitDraft) => ({
        ...unit,
        clientKey: unit.uuid || crypto.randomUUID(),
        features: unit.features ?? [],
      })));
      queryClient.invalidateQueries({
        predicate: (query) => typeof query.queryKey[0] === "string" && String(query.queryKey[0]).includes("properties"),
      });
      toast({ title: t("propertyForm.building.saved"), description: t("propertyForm.building.saved_desc") });
      onClose();
    },
    onError: (error: Error) => {
      toast({ title: t("common.error"), description: error.message, variant: "destructive" });
    },
  });

  const featureIds = useMemo(() => [
    ...FEATURE_GROUPS.amenities,
    ...FEATURE_GROUPS.additionalFeatures,
    ...FEATURE_GROUPS.specialFeatures,
  ], []);

  const updateUnit = (clientKey: string, patch: Partial<UnitRow>) => {
    setUnits((current) => current.map((unit) => unit.clientKey === clientKey ? { ...unit, ...patch } : unit));
  };

  const removeUnit = async (unit: UnitRow) => {
    if (unit.uuid) {
      if (!window.confirm(t("propertyForm.building.remove_saved"))) return;
      await apiRequest("DELETE", `/api/properties/${unit.uuid}`);
    }
    setUnits((current) => current.filter((item) => item.clientKey !== unit.clientKey));
  };

  return (
    <div className="space-y-8 px-4 sm:px-6" data-testid="building-property-form">
      <div>
        <h2 className="text-2xl font-bold">{t("propertyForm.building.title")}</h2>
        <p className="text-sm text-muted-foreground mt-1">{t("propertyForm.building.help")}</p>
      </div>

      {phase === "edit" ? (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <Label>{t("common.reference")}</Label>
              <Input
                value={building.reference ?? ""}
                onChange={(event) => setBuilding((current) => ({ ...current, reference: event.target.value }))}
                data-testid="input-building-reference"
              />
            </div>
            <div>
              <Label>{t("propertyForm.label.property_type")}</Label>
              <Select
                value="Edificios"
                onValueChange={(value) => {
                  if (value !== "Edificios") onChangeType?.(value, building, units);
                }}
              >
                <SelectTrigger data-testid="select-building-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Edificios">{t("manage.client_pref_option.property_type.edificios")}</SelectItem>
                  {UNIT_PROPERTY_TYPES.map((type) => (
                    <SelectItem key={type} value={type}>{type}</SelectItem>
                  ))}
                  <SelectItem value="Terrenos">{t("manage.client_pref_option.property_type.terrenos")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {fieldVisible(presentation, "numberOfFloors") && (
              <div>
                <Label>{t("propertyForm.label.number_of_floors")}</Label>
                <Input
                  type="number"
                  min={0}
                  value={building.numberOfFloors ?? ""}
                  onChange={(event) => setBuilding((current) => ({ ...current, numberOfFloors: event.target.value }))}
                  data-testid="input-number-of-floors"
                />
              </div>
            )}
          </div>

          <AddressValidator
            initialLocality={building.locality}
            initialStreetName={building.streetName}
            initialStreetNumber={building.streetNumber}
            initialFormattedAddress={building.address}
            initialLatitude={building.latitude}
            initialLongitude={building.longitude}
            onAddressValidated={(data) => setBuilding((current) => ({
              ...current,
              address: data.formattedAddress,
              locality: data.locality,
              streetName: data.streetName,
              streetNumber: data.streetNumber,
              latitude: data.latitude,
              longitude: data.longitude,
            }))}
          />

          <div>
            <Label>{t("propertyForm.label.neighborhood")}</Label>
            <Select
              value={building.neighborhood || undefined}
              onValueChange={(value) => {
                for (const cityData of ALL_CITIES) {
                  for (const district of cityData.districts) {
                    if (district.neighborhoods.includes(value)) {
                      setBuilding((current) => ({
                        ...current,
                        neighborhood: value,
                        city: cityData.city,
                        district: district.district,
                      }));
                    }
                  }
                }
              }}
            >
              <SelectTrigger data-testid="select-building-neighborhood">
                <SelectValue placeholder={t("propertyForm.placeholder.search_neighborhood")} />
              </SelectTrigger>
              <SelectContent>
                {ALL_CITIES.flatMap((cityData) => cityData.districts.flatMap((district) =>
                  district.neighborhoods.map((neighborhood) => (
                    <SelectItem key={`${cityData.city}-${neighborhood}`} value={neighborhood}>
                      {neighborhood} ({district.district})
                    </SelectItem>
                  )),
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
            {featureIds.map((feature) => (
              <label key={feature} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={building.features?.includes(feature) ?? false}
                  onCheckedChange={(checked) => setBuilding((current) => ({
                    ...current,
                    features: checked
                      ? [...(current.features ?? []), feature]
                      : (current.features ?? []).filter((item) => item !== feature),
                  }))}
                />
                {t(`manage.property_feature.${feature}`)}
              </label>
            ))}
          </div>

          <div>
            <Label>{t("propertyForm.label.additional_information")}</Label>
            <Textarea
              value={building.additionalInformation ?? ""}
              onChange={(event) => setBuilding((current) => ({ ...current, additionalInformation: event.target.value }))}
              data-testid="textarea-building-notes"
            />
          </div>

          {savedUuid && <PropertyDocumentsPanel propertyUuid={savedUuid} />}

          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold">{t("propertyForm.building.units")}</h3>
              <Button type="button" variant="outline" onClick={() => setUnits((current) => [...current, newUnit()])} data-testid="button-add-unit">
                <Plus className="h-4 w-4 mr-1" />
                {t("propertyForm.building.add_unit")}
              </Button>
            </div>
            {units.map((unit) => {
              const unitPresentation = resolveFormPresentation({
                businessType,
                propertyType: unit.type,
                showAllDetails: false,
              });
              return (
                <div key={unit.clientKey} className="border rounded-lg p-4 space-y-3" data-testid={`building-unit-${unit.clientKey}`}>
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                    <Input
                      value={unit.reference ?? ""}
                      placeholder={t("common.reference")}
                      onChange={(event) => updateUnit(unit.clientKey, { reference: event.target.value })}
                      data-testid="input-unit-reference"
                    />
                    <Select value={unit.type ?? undefined} onValueChange={(value) => updateUnit(unit.clientKey, { type: value })}>
                      <SelectTrigger data-testid="select-unit-type"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {UNIT_PROPERTY_TYPES.map((type) => (
                          <SelectItem key={type} value={type}>{type}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {fieldVisible(unitPresentation, "planta") && (
                      <Select value={unit.planta ?? undefined} onValueChange={(value) => updateUnit(unit.clientKey, { planta: value })}>
                        <SelectTrigger><SelectValue placeholder={t("propertyForm.label.floor")} /></SelectTrigger>
                        <SelectContent>
                          {FLOOR_LEVELS.map((level) => <SelectItem key={level} value={level}>{level}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    )}
                    {fieldVisible(unitPresentation, "puerta") && (
                      <Input
                        value={unit.puerta ?? ""}
                        placeholder={unit.type === "Parking" ? t("propertyForm.label.parking_space") : t("propertyForm.label.unit_identifier")}
                        onChange={(event) => updateUnit(unit.clientKey, { puerta: event.target.value })}
                      />
                    )}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                    {fieldVisible(unitPresentation, "superficie") && (
                      <Input
                        type="number"
                        value={unit.superficie ?? ""}
                        placeholder={t("propertyForm.label.surface")}
                        onChange={(event) => updateUnit(unit.clientKey, { superficie: event.target.value === "" ? null : Number(event.target.value) })}
                      />
                    )}
                    {fieldVisible(unitPresentation, "housingType") && (
                      <Select value={unit.housingType ?? undefined} onValueChange={(value) => updateUnit(unit.clientKey, { housingType: value })}>
                        <SelectTrigger><SelectValue placeholder={t("propertyForm.label.housing_type")} /></SelectTrigger>
                        <SelectContent>
                          {housingTypes.map((type) => <SelectItem key={type} value={type}>{type}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    )}
                    {fieldVisible(unitPresentation, "bedrooms") && (
                      <Input
                        type="number"
                        value={unit.bedrooms ?? ""}
                        placeholder={t("propertyForm.label.bedrooms")}
                        onChange={(event) => updateUnit(unit.clientKey, { bedrooms: event.target.value === "" ? null : Number(event.target.value) })}
                      />
                    )}
                    {fieldVisible(unitPresentation, "bathrooms") && (
                      <Input
                        type="number"
                        value={unit.bathrooms ?? ""}
                        placeholder={t("propertyForm.label.bathrooms")}
                        onChange={(event) => updateUnit(unit.clientKey, { bathrooms: event.target.value === "" ? null : Number(event.target.value) })}
                      />
                    )}
                  </div>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setUnits((current) => {
                        const index = current.findIndex((item) => item.clientKey === unit.clientKey);
                        const copy = { ...duplicateUnitDraft(unit), clientKey: crypto.randomUUID() };
                        const next = [...current];
                        next.splice(index + 1, 0, copy);
                        return next;
                      })}
                      data-testid="button-duplicate-unit"
                    >
                      <Copy className="h-4 w-4 mr-1" />
                      {t("propertyForm.building.duplicate_unit")}
                    </Button>
                    <Button type="button" variant="outline" size="sm" onClick={() => removeUnit(unit)} data-testid="button-remove-unit">
                      <Trash2 className="h-4 w-4 mr-1" />
                      {t("propertyForm.building.remove_unit")}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <div className="space-y-3" data-testid="building-review">
          <p className="font-medium">{building.reference || building.address}</p>
          <p className="text-sm text-muted-foreground">{building.address} · {building.neighborhood}</p>
          <ul className="space-y-2">
            {units.map((unit) => (
              <li key={unit.clientKey} className="text-sm border rounded px-3 py-2">
                {unit.reference || "—"} · {unit.type} · {unit.planta || "—"} · {unit.puerta || "—"} · {unit.superficie ?? "—"} m²
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex justify-between gap-3">
        <Button type="button" variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
        <div className="flex gap-2">
          {phase === "review" && (
            <Button type="button" variant="outline" onClick={() => setPhase("edit")}>{t("common.previous")}</Button>
          )}
          {phase === "edit" ? (
            <Button type="button" onClick={() => setPhase("review")} data-testid="button-review-building">
              {t("propertyForm.building.review")}
            </Button>
          ) : (
            <Button type="button" onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending} data-testid="button-save-building">
              {saveMutation.isPending ? t("propertyForm.button.saving") : t("propertyForm.building.save")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
