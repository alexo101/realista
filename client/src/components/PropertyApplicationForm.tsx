import { sessionFetch } from "@/lib/queryClient";
import { useState, useEffect } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { useUser } from "@/contexts/user-context";
import { CalendarIcon, CheckCircle } from "lucide-react";
import { format } from "date-fns";
import { es } from "date-fns/locale";
import { cn } from "@/lib/utils";

// Two-hour time intervals for visit scheduling
const TIME_INTERVALS = [
  { id: "09:00-11:00", label: "09:00 - 11:00" },
  { id: "11:00-13:00", label: "11:00 - 13:00" },
  { id: "13:00-15:00", label: "13:00 - 15:00" },
  { id: "15:00-17:00", label: "15:00 - 17:00" },
  { id: "17:00-19:00", label: "17:00 - 19:00" },
  { id: "19:00-21:00", label: "19:00 - 21:00" }
];

// Enhanced validation schema with specific rules
const applicationSchema = z.object({
  name: z.string()
    .min(2, "El nombre debe tener al menos 2 caracteres")
    .max(50, "El nombre no puede exceder 50 caracteres")
    .regex(/^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s]+$/, "El nombre solo puede contener letras y espacios")
    .refine(val => val.trim().length > 0, "El nombre es obligatorio"),
  
  phone: z.string()
    .min(9, "El teléfono debe tener exactamente 9 dígitos")
    .max(9, "El teléfono debe tener exactamente 9 dígitos")
    .regex(/^[6-9]\d{8}$/, "Ingresa un número de teléfono español válido (9 dígitos, comenzando con 6, 7, 8 o 9)"),
  
  email: z.string()
    .min(1, "El correo electrónico es obligatorio")
    .email("Ingresa una dirección de correo electrónico válida")
    .max(100, "El correo electrónico no puede exceder 100 caracteres")
    .refine(val => {
      // Additional email validation for common patterns
      const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
      return emailRegex.test(val);
    }, "Formato de correo electrónico no válido"),
  
  visitDate: z.date().optional(),
  visitTimeSlots: z.array(z.string()).max(3, "Máximo 3 horarios permitidos").optional(),
  message: z.string().optional(),
});

type ApplicationFormValues = z.infer<typeof applicationSchema>;

interface PropertyApplicationFormProps {
  propertyUuid: string;
  agentId?: number;
  onSuccess?: () => void;
}

export function PropertyApplicationForm({ propertyUuid, agentId, onSuccess }: PropertyApplicationFormProps) {
  const { user } = useUser();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [clientData, setClientData] = useState<any>(null);

  const form = useForm<ApplicationFormValues>({
    resolver: zodResolver(applicationSchema),
    defaultValues: {
      name: "",
      phone: "",
      email: "",
      visitTimeSlots: [],
      message: "",
    },
  });

  // Fetch client data and auto-populate form when user is logged in
  useEffect(() => {
    const fetchClientData = async () => {
      if (user && user.isClient && user.id) {
        try {
          const response = await fetch(`/api/clients/${user.id}`);
          if (response.ok) {
            const data = await response.json();
            setClientData(data);
            
            // Auto-populate form with client data
            const fullName = [data.name, data.surname].filter(Boolean).join(' ').trim();
            if (fullName) {
              form.setValue("name", fullName);
            }
            if (data.phone && data.phone !== "000000000") {
              form.setValue("phone", data.phone);
            }
            if (data.email) {
              form.setValue("email", data.email);
            }
          }
        } catch (error) {
          console.error("Error fetching client data:", error);
        }
      }
    };
    
    fetchClientData();
  }, [user, form]);

  const selectedTimeSlots = form.watch("visitTimeSlots") || [];
  const visitDate = form.watch("visitDate");
  
  // Watch field values for real-time validation feedback
  const nameValue = form.watch("name");
  const phoneValue = form.watch("phone");
  const emailValue = form.watch("email");
  
  // Check validation status for each field
  const isNameValid = nameValue && nameValue.trim().length >= 2 && /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s]+$/.test(nameValue.trim());
  const isPhoneValid = phoneValue && /^[6-9]\d{8}$/.test(phoneValue);
  const isEmailValid = emailValue && /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(emailValue);

  const handleTimeSlotChange = (timeSlotId: string, checked: boolean) => {
    const currentSlots = selectedTimeSlots;
    if (checked) {
      if (currentSlots.length < 3) {
        form.setValue("visitTimeSlots", [...currentSlots, timeSlotId]);
      } else {
        toast({
          title: "Máximo de horarios alcanzado",
          description: "Solo puedes seleccionar hasta 3 horarios de visita",
          variant: "destructive",
        });
      }
    } else {
      form.setValue("visitTimeSlots", currentSlots.filter(slot => slot !== timeSlotId));
    }
  };

  const handleSubmit = async (data: ApplicationFormValues) => {
    try {
      setIsSubmitting(true);
      
      // Get agent ID if not provided. Owner listings have no agent.
      let targetAgentId = agentId;
      let ownerListing = false;
      
      if (!targetAgentId) {
        const propertyResponse = await fetch(`/api/properties/${propertyUuid}`);
        if (!propertyResponse.ok) {
          throw new Error("No se pudo obtener la información de la propiedad");
        }
        const propertyData = await propertyResponse.json();
        targetAgentId = propertyData.agentId;
        ownerListing = !propertyData.agentId && !!propertyData.clientId;
        
        if (!targetAgentId && !ownerListing) {
          throw new Error("No se pudo identificar el agente para esta propiedad");
        }
      }

      // Build the complete message, including visit info for guest users and owner listings
      let fullMessage = data.message || "";
      const hasVisitRequest = data.visitDate && data.visitTimeSlots && data.visitTimeSlots.length > 0;
      
      // Owner listings have no agent calendar. Keep the visit request inside the message.
      if (hasVisitRequest && (ownerListing || !user || !user.isClient)) {
        const visitInfo = `\n\nSolicitud de visita:\nFecha: ${format(data.visitDate!, "PPP", { locale: es })}\nHorarios preferidos: ${data.visitTimeSlots!.map(slot => 
          TIME_INTERVALS.find(t => t.id === slot)?.label
        ).join(", ")}`;
        fullMessage += visitInfo;
      }

      // Prepare inquiry data with complete message. The server binds the recipient.
      const inquiryData: Record<string, unknown> = {
        name: data.name,
        email: data.email,
        phone: data.phone,
        message: fullMessage,
        propertyUuid,
        status: "pendiente"
      };
      if (!ownerListing && targetAgentId) {
        inquiryData.agentId = targetAgentId;
      }

      // Send ONE inquiry (with visit info already included for guests)
      const inquiryResponse = await sessionFetch("/api/inquiries", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(inquiryData),
      });
      
      if (!inquiryResponse.ok) {
        const errorData = await inquiryResponse.json();
        throw new Error(errorData.message || "Error al enviar la consulta");
      }

      // For logged-in clients with visit requests, create separate visit request entries.
      // Owner listings keep that request in the message instead of an agent calendar.
      if (hasVisitRequest && user && user.isClient && !ownerListing && targetAgentId) {
        for (const timeSlot of data.visitTimeSlots!) {
          const visitRequestData = {
            propertyUuid,
            clientId: user.id,
            agentId: targetAgentId,
            requestedDate: data.visitDate!.toISOString(),
            requestedTime: timeSlot,
            clientNotes: data.message || "",
          };

          const visitResponse = await sessionFetch("/api/property-visit-requests", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(visitRequestData),
          });

          if (!visitResponse.ok) {
            console.warn("Error creating visit request for time slot:", timeSlot);
            // Continue with other time slots even if one fails
          }
        }
      }

      // Update client profile with any new information if logged in
      if (user && user.isClient && user.id) {
        const updateData: Record<string, any> = {};
        
        if (data.phone && /^[6-9]\d{8}$/.test(data.phone)) {
          updateData.phone = data.phone;
        }
        
        // Check if name has changed (split into name/surname if space exists)
        const currentFullName = [clientData?.name, clientData?.surname].filter(Boolean).join(' ').trim();
        if (data.name && data.name !== currentFullName) {
          const nameParts = data.name.trim().split(' ');
          if (nameParts.length > 1) {
            updateData.name = nameParts[0];
            updateData.surname = nameParts.slice(1).join(' ');
          } else {
            updateData.name = data.name.trim();
          }
        }
        
        // Only send update if there are changes
        if (Object.keys(updateData).length > 0) {
          try {
            await sessionFetch(`/api/clients/${user.id}/profile`, {
              method: "PUT",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(updateData),
            });
            queryClient.invalidateQueries({ queryKey: [`/api/clients/${user.id}`] });
          } catch (error) {
            console.warn("Could not update client profile:", error);
          }
        }
      }
      
      // Success
      toast({
        title: "Solicitud enviada con éxito",
        description: data.visitDate && data.visitTimeSlots && data.visitTimeSlots.length > 0 
          ? "Tu consulta y solicitud de visita han sido enviadas. ¡Nos pondremos en contacto contigo pronto!"
          : "¡Nos pondremos en contacto contigo pronto!",
      });
      
      form.reset();
      queryClient.invalidateQueries({ queryKey: ['/api/inquiries'] });
      queryClient.invalidateQueries({ queryKey: ['/api/property-visit-requests'] });
      
      if (onSuccess) {
        onSuccess();
      }
      
    } catch (error) {
      console.error("Error al enviar solicitud:", error);
      toast({
        title: "Error al enviar solicitud",
        description: (error as Error).message || "Por favor, inténtalo de nuevo más tarde",
        variant: "destructive",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Form {...form}>
      <form
        onSubmit={form.handleSubmit(handleSubmit)}
        className="space-y-4"
      >
        <FormField
          control={form.control}
          name="name"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="flex items-center gap-2">
                Nombre
                {isNameValid && (
                  <CheckCircle className="h-4 w-4 text-green-600" />
                )}
              </FormLabel>
              <FormControl>
                <div className="relative">
                  <Input 
                    {...field} 
                    placeholder="Introduce tu nombre completo"
                    className={cn(
                      isNameValid && "border-green-500 focus:border-green-600",
                      field.value && !isNameValid && "border-red-500 focus:border-red-600"
                    )}
                  />
                </div>
              </FormControl>
              {isNameValid && (
                <div className="text-sm text-green-600 flex items-center gap-1">
                  <CheckCircle className="h-3 w-3" />
                  Nombre válido
                </div>
              )}
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="phone"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="flex items-center gap-2">
                Teléfono
                {isPhoneValid && (
                  <CheckCircle className="h-4 w-4 text-green-600" />
                )}
              </FormLabel>
              <FormControl>
                <div className="relative">
                  <Input 
                    type="tel" 
                    {...field} 
                    placeholder="Ej: 612345678"
                    maxLength={9}
                    className={cn(
                      isPhoneValid && "border-green-500 focus:border-green-600",
                      field.value && !isPhoneValid && "border-red-500 focus:border-red-600"
                    )}
                    onChange={(e) => {
                      // Only allow digits
                      const value = e.target.value.replace(/\D/g, '');
                      field.onChange(value);
                    }}
                  />
                </div>
              </FormControl>
              {isPhoneValid && (
                <div className="text-sm text-green-600 flex items-center gap-1">
                  <CheckCircle className="h-3 w-3" />
                  Número de teléfono válido
                </div>
              )}
              {field.value && field.value.length > 0 && !isPhoneValid && (
                <div className="text-sm text-muted-foreground">
                  Formato: 9 dígitos comenzando con 6, 7, 8 o 9
                </div>
              )}
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="email"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="flex items-center gap-2">
                Correo electrónico
                {isEmailValid && (
                  <CheckCircle className="h-4 w-4 text-green-600" />
                )}
              </FormLabel>
              <FormControl>
                <div className="relative">
                  <Input 
                    type="email" 
                    {...field} 
                    placeholder="ejemplo@correo.com"
                    className={cn(
                      isEmailValid && "border-green-500 focus:border-green-600",
                      field.value && !isEmailValid && "border-red-500 focus:border-red-600"
                    )}
                  />
                </div>
              </FormControl>
              {isEmailValid && (
                <div className="text-sm text-green-600 flex items-center gap-1">
                  <CheckCircle className="h-3 w-3" />
                  Dirección de correo válida
                </div>
              )}
              {field.value && field.value.length > 0 && !isEmailValid && (
                <div className="text-sm text-muted-foreground">
                  Introduce una dirección de correo válida
                </div>
              )}
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="visitDate"
          render={({ field }) => (
            <FormItem className="flex flex-col">
              <FormLabel>Fecha de visita (opcional)</FormLabel>
              <Popover>
                <PopoverTrigger asChild>
                  <FormControl>
                    <Button
                      variant="outline"
                      className={cn(
                        "w-full pl-3 text-left font-normal",
                        !field.value && "text-muted-foreground"
                      )}
                    >
                      {field.value ? (
                        format(field.value, "PPP", { locale: es })
                      ) : (
                        <span>Selecciona una fecha</span>
                      )}
                      <CalendarIcon className="ml-auto h-4 w-4 opacity-50" />
                    </Button>
                  </FormControl>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={field.value}
                    onSelect={field.onChange}
                    disabled={(date) =>
                      date < new Date() || date < new Date("1900-01-01")
                    }
                    locale={es}
                    initialFocus
                  />
                </PopoverContent>
              </Popover>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="visitTimeSlots"
          render={() => (
            <FormItem>
              <FormLabel>Hora de visita (opcional)</FormLabel>
              <div className="text-sm text-muted-foreground mb-2">
                Selecciona hasta 3 horarios de preferencia
              </div>
              <div className="grid grid-cols-1 gap-2">
                {TIME_INTERVALS.map((timeInterval) => (
                  <FormItem
                    key={timeInterval.id}
                    className="flex flex-row items-start space-x-3 space-y-0"
                  >
                    <FormControl>
                      <Checkbox
                        checked={selectedTimeSlots.includes(timeInterval.id)}
                        onCheckedChange={(checked) => 
                          handleTimeSlotChange(timeInterval.id, checked as boolean)
                        }
                        disabled={!visitDate || (selectedTimeSlots.length >= 3 && !selectedTimeSlots.includes(timeInterval.id))}
                      />
                    </FormControl>
                    <FormLabel className={cn(
                      "text-sm font-normal cursor-pointer",
                      (!visitDate || (selectedTimeSlots.length >= 3 && !selectedTimeSlots.includes(timeInterval.id))) && "text-muted-foreground"
                    )}>
                      {timeInterval.label}
                    </FormLabel>
                  </FormItem>
                ))}
              </div>
              {!visitDate && (
                <div className="text-xs text-muted-foreground">
                  Primero selecciona una fecha para habilitar los horarios
                </div>
              )}
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="message"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Mensaje (opcional)</FormLabel>
              <FormControl>
                <Textarea 
                  placeholder="Añade cualquier información adicional..."
                  className="resize-none"
                  {...field} 
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <Button
          type="submit"
          className="w-full"
          disabled={isSubmitting}
        >
          {isSubmitting ? "Enviando solicitud..." : "Enviar solicitud"}
        </Button>
      </form>
    </Form>
  );
}