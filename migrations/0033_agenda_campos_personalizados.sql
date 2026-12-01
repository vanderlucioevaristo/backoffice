-- Campos personalizados configuráveis da Agenda (Raça do Pet, Porte, Peso + 3 campos adicionais com descrição editável)
ALTER TABLE empresas ADD COLUMN agenda_campos_config TEXT;
ALTER TABLE agendamentos ADD COLUMN campos_personalizados TEXT;
