from uuid import UUID
from pydantic import BaseModel, Field

class OrderItemInput(BaseModel):
    menu_item_id: UUID
    qty: int = Field(ge=1, le=20)
    course_number: int = Field(default=1, ge=1, le=10)
    modifiers: list[str] = Field(default_factory=list)

class CreateOrderRequest(BaseModel):
    session_id: UUID
    restaurant_id: UUID
    items: list[OrderItemInput] = Field(min_length=1)

class OrderResponse(BaseModel):
    order_id: UUID
    status: str
    courses_created: int
    tickets_created: int
    auto_86_ingredients: list[str]
    course_ids: dict[int, str] = Field(default_factory=dict)

class FireCourseRequest(BaseModel):
    restaurant_id: UUID

class AdvanceTicketRequest(BaseModel):
    restaurant_id: UUID
    new_status: str  # 'PREPPING' or 'READY'